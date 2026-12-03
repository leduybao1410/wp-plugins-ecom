<?php
/**
 * The plugin's one wp-admin screen: WooCommerce → Wholesale Orders. Top to
 * bottom:
 *
 *   1. The order log (Epic_Wholesale_Orders_List_Table over the CPT).
 *   2. **Price levels** — admin defines pricing levels (name + % discount off
 *      the base wholesale price). Each wholesale customer is assigned one
 *      level; the storefront shows prices discounted for their level.
 *   3. **Wholesale customers** — which registered users can place wholesale
 *      orders (a searchable multi-select reusing WooCommerce's
 *      `wc-enhanced-select` + `WC_AJAX::json_search_customers`), plus which
 *      level each customer is on (defaults to the site's default level).
 *   4. **Shared secret** — authenticates the Next.js site's calls into this
 *      plugin's REST routes.
 *
 * Sections 2 and 3 post to admin-post.php handlers (nonce-checked); section 4
 * uses the standard options.php form. The notification emails' own
 * subject/heading/recipient live under WooCommerce → Settings → Emails.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Epic_Wholesale_Orders_Settings {

	const PAGE_SLUG = 'epic-wholesale-orders';

	const OPTION_SECRET    = 'epic_wholesale_orders_shared_secret';
	const OPTION_IDENTITY_SECRET = 'epic_identity_secret';
	const OPTION_CUSTOMERS = 'epic_wholesale_orders_customers';

	public static function add_menu() {
		add_submenu_page(
			'woocommerce',
			__( 'Wholesale Orders', 'epic-wholesale-orders' ),
			__( 'Wholesale Orders', 'epic-wholesale-orders' ),
			'manage_woocommerce',
			self::PAGE_SLUG,
			array( __CLASS__, 'render_page' )
		);
	}

	public static function register_setting() {
		register_setting(
			'epic_wholesale_orders',
			self::OPTION_SECRET,
			array(
				'type'              => 'string',
				'sanitize_callback' => array( __CLASS__, 'sanitize_shared_secret' ),
				'default'           => '',
			)
		);
		register_setting(
			'epic_wholesale_orders',
			self::OPTION_IDENTITY_SECRET,
			array(
				'type'              => 'string',
				'sanitize_callback' => array( __CLASS__, 'sanitize_identity_secret' ),
				'show_in_rest'      => false,
			)
		);

	}

	public static function get_shared_secret() {
		return get_option( self::OPTION_SECRET, '' );
	}

	/**
	 * Keeps the stored secret when the masked field is submitted empty. The
	 * field renders blank on purpose (see render_page) so the value never
	 * appears in the page source; an empty POST therefore means "leave the
	 * saved secret alone", not "clear it".
	 */
	public static function sanitize_shared_secret( $value ) {
		$value = sanitize_text_field( $value );
		return '' === $value ? self::get_shared_secret() : $value;
	}

	public static function sanitize_identity_secret( $value ) {
		$saved = (string) get_option( self::OPTION_IDENTITY_SECRET, '' );
		if ( ! current_user_can( 'manage_options' ) || ( defined( 'EPIC_IDENTITY_SECRET' ) && EPIC_IDENTITY_SECRET ) ) {
			return $saved;
		}
		$value = is_string( $value ) ? trim( $value ) : '';
		if ( '' === $value ) {
			return $saved;
		}
		if ( ! preg_match( '/^[!-~]{32,255}$/D', $value ) ) {
			add_settings_error( self::OPTION_IDENTITY_SECRET, 'invalid_identity_secret', __( 'Use an identity signing key of 32–255 characters without spaces.', 'epic-wholesale-orders' ) );
			return $saved;
		}
		return $value;
	}

	// ------------------------------------------------------------------
	// admin-post handlers
	// ------------------------------------------------------------------

	private static function redirect_with_notice( $notice ) {
		wp_safe_redirect(
			add_query_arg(
				array(
					'page'   => self::PAGE_SLUG,
					'notice' => $notice,
				),
				admin_url( 'admin.php' )
			)
		);
		exit;
	}

	/** Saves the price levels (edit / delete / default). */
	public static function handle_save_levels() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to do this.', 'epic-wholesale-orders' ) );
		}
		check_admin_referer( 'epic_wo_save_levels' );

		$raw_levels = isset( $_POST['levels'] ) && is_array( $_POST['levels'] ) ? wp_unslash( $_POST['levels'] ) : array(); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- sanitized per-field below.

		$levels = array();
		foreach ( $raw_levels as $key => $level ) {
			$key = sanitize_key( (string) $key );
			if ( '' === $key ) {
				continue;
			}
			if ( ! empty( $level['delete'] ) ) {
				continue;
			}
			$levels[ $key ] = array(
				'name'     => isset( $level['name'] ) ? sanitize_text_field( (string) $level['name'] ) : '',
				'discount' => isset( $level['discount'] ) ? (float) $level['discount'] : 0,
			);
		}

		$default_key = isset( $_POST['levels_default'] ) ? sanitize_key( (string) $_POST['levels_default'] ) : '';

		Epic_Wholesale_Orders_Store::save_levels( $levels, $default_key );

		self::redirect_with_notice( 'levels_saved' );
	}

	/** Appends one new level at the default discount and redirects back. */
	public static function handle_add_level() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to do this.', 'epic-wholesale-orders' ) );
		}
		check_admin_referer( 'epic_wo_add_level' );

		$levels = Epic_Wholesale_Orders_Store::get_levels();

		$next = 1;
		foreach ( array_keys( $levels ) as $key ) {
			if ( preg_match( '/^level_(\d+)$/', $key, $m ) ) {
				$next = max( $next, (int) $m[1] + 1 );
			}
		}
		$new_key = 'level_' . $next;
		$levels[ $new_key ] = array(
			'name'     => sprintf( /* translators: %d: level number */ __( 'Level %d', 'epic-wholesale-orders' ), $next ),
			'discount' => 0,
		);

		Epic_Wholesale_Orders_Store::save_levels( $levels, Epic_Wholesale_Orders_Store::get_default_level_key() );

		self::redirect_with_notice( 'level_added' );
	}

	/** Saves the whitelist (searchable multi-select) + each customer's level. */
	public static function handle_save_customers() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to do this.', 'epic-wholesale-orders' ) );
		}
		check_admin_referer( 'epic_wo_save_customers' );

		$raw_ids = isset( $_POST[ self::OPTION_CUSTOMERS ] ) && is_array( $_POST[ self::OPTION_CUSTOMERS ] ) ? wp_unslash( $_POST[ self::OPTION_CUSTOMERS ] ) : array(); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- sanitized below.

		$ids = array();
		foreach ( $raw_ids as $id ) {
			$id = absint( $id );
			if ( $id > 0 ) {
				$ids[ $id ] = $id;
			}
		}
		$ids = array_values( $ids );

		Epic_Wholesale_Orders_Store::set_customers( $ids );

		// Assign the posted levels to the still-whitelisted users; drop the
		// level meta for users no longer whitelisted.
		$raw_levels = isset( $_POST['customer_levels'] ) && is_array( $_POST['customer_levels'] ) ? wp_unslash( $_POST['customer_levels'] ) : array(); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- sanitized via Store::set_customer_level().

		$whitelist = Epic_Wholesale_Orders_Store::get_customers();
		foreach ( $whitelist as $user_id ) {
			if ( isset( $raw_levels[ $user_id ] ) ) {
				Epic_Wholesale_Orders_Store::set_customer_level( $user_id, (string) $raw_levels[ $user_id ] );
			}
		}
		foreach ( array_keys( $raw_levels ) as $user_id ) {
			if ( ! in_array( (int) $user_id, $whitelist, true ) ) {
				delete_user_meta( (int) $user_id, Epic_Wholesale_Orders_Store::USER_META_LEVEL );
			}
		}

		// VIP flags: a VIP customer sees no prices on the storefront wholesale
		// page; the seller sets a final per-item price on each order afterwards.
		$raw_vip = isset( $_POST['customer_vip'] ) && is_array( $_POST['customer_vip'] ) ? wp_unslash( $_POST['customer_vip'] ) : array(); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- sanitized via Store::set_vip().
		foreach ( $whitelist as $user_id ) {
			$is_vip = isset( $raw_vip[ $user_id ] ) && 'yes' === sanitize_key( (string) $raw_vip[ $user_id ] );
			Epic_Wholesale_Orders_Store::set_vip( $user_id, $is_vip );
		}

		self::redirect_with_notice( 'customers_saved' );
	}

	/**
	 * Handles the list table's per-row "Delete" link — a plain nonce-checked
	 * GET action, same convention as epic-wholesale-inquiries.
	 */
	private static function maybe_handle_delete() {
		if ( ! isset( $_GET['action'], $_GET['id'] ) || 'delete' !== $_GET['action'] ) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- nonce checked via check_admin_referer() below.
			return;
		}
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			return;
		}

		$id = (int) $_GET['id']; // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- see check_admin_referer() below.
		check_admin_referer( 'epic_wholesale_order_delete_' . $id );

		Epic_Wholesale_Orders_Store::delete( $id );

		self::redirect_with_notice( 'deleted' );
	}

	// ------------------------------------------------------------------
	// Page
	// ------------------------------------------------------------------

	public static function render_page() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			return;
		}

		self::maybe_handle_delete();

		require_once EPIC_WHOLESALE_ORDERS_DIR . 'includes/class-list-table.php';
		$list_table = new Epic_Wholesale_Orders_List_Table();
		$list_table->prepare_items();

		$email_settings_url = admin_url( 'admin.php?page=wc-settings&tab=email&section=epic_wholesale_order_admin' );

		$notices = array(
			'deleted'         => __( 'Wholesale order deleted.', 'epic-wholesale-orders' ),
			'levels_saved'    => __( 'Price levels saved.', 'epic-wholesale-orders' ),
			'level_added'     => __( 'A new price level was added.', 'epic-wholesale-orders' ),
			'customers_saved' => __( 'Wholesale customers saved.', 'epic-wholesale-orders' ),
		);
		$notice = isset( $_GET['notice'] ) ? sanitize_key( wp_unslash( $_GET['notice'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- read-only notice display.
		?>
		<div class="wrap">
			<h1><?php esc_html_e( 'Wholesale Orders', 'epic-wholesale-orders' ); ?></h1>

			<?php if ( isset( $notices[ $notice ] ) ) : ?>
				<div class="notice notice-success is-dismissible">
					<p><?php echo esc_html( $notices[ $notice ] ); ?></p>
				</div>
			<?php endif; ?>

			<style>
				.epic_wholesale_orders { table-layout: auto; }
				.epic_wholesale_orders .column-order_ref,
				.epic_wholesale_orders .column-date,
				.epic_wholesale_orders .column-payment,
				.epic_wholesale_orders .column-status,
				.epic_wholesale_orders .column-level,
				.epic_wholesale_orders .column-emails {
					white-space: nowrap;
				}
				.epic-wo-levels input.wide { width: 100%; }
			</style>

			<form method="get">
				<input type="hidden" name="page" value="<?php echo esc_attr( self::PAGE_SLUG ); ?>" />
				<?php $list_table->display(); ?>
			</form>

			<hr style="margin: 32px 0 24px;" />

			<p><?php esc_html_e( 'Manage prices by customer email in EPIC Admin Dashboard → Wholesale → Customer price lists.', 'epic-wholesale-orders' ); ?></p>

			<h2><?php esc_html_e( 'Shared secret', 'epic-wholesale-orders' ); ?></h2>
			<form method="post" action="options.php">
				<?php settings_fields( 'epic_wholesale_orders' ); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row">
							<label for="epic_wholesale_orders_shared_secret"><?php esc_html_e( 'Shared secret', 'epic-wholesale-orders' ); ?></label>
						</th>
						<td>
							<?php $epic_secret_is_set = '' !== self::get_shared_secret(); ?>
							<input
								type="password"
								id="epic_wholesale_orders_shared_secret"
								name="<?php echo esc_attr( self::OPTION_SECRET ); ?>"
								value=""
								placeholder="<?php echo esc_attr( $epic_secret_is_set ? '••••••••••' : '' ); ?>"
								class="regular-text code"
								autocomplete="new-password"
							/>
							<p class="description">
								<?php esc_html_e( 'Authenticates the Next.js website\'s calls into this plugin\'s REST routes. Set the same value in the website\'s EPIC_WHOLESALE_ORDERS_SHARED_SECRET environment variable.', 'epic-wholesale-orders' ); ?>
								<?php if ( $epic_secret_is_set ) : ?>
									<br />
									<?php esc_html_e( 'A secret is saved. Leave this field blank to keep it, or paste a new value to replace it.', 'epic-wholesale-orders' ); ?>
								<?php endif; ?>
							</p>
						</td>
					</tr>
					<?php if ( current_user_can( 'manage_options' ) ) : ?>
						<tr>
							<th scope="row">
								<label for="epic_identity_secret"><?php esc_html_e( 'Identity signing key (EPIC_IDENTITY_SECRET)', 'epic-wholesale-orders' ); ?></label>
							</th>
							<td>
								<?php if ( defined( 'EPIC_IDENTITY_SECRET' ) && EPIC_IDENTITY_SECRET ) : ?>
									<p><?php esc_html_e( 'The server configuration controls this key.', 'epic-wholesale-orders' ); ?></p>
								<?php else : ?>
									<input type="password" id="epic_identity_secret" name="<?php echo esc_attr( self::OPTION_IDENTITY_SECRET ); ?>"
										class="regular-text code" value="" autocomplete="new-password" maxlength="255"
										placeholder="<?php echo esc_attr( get_option( self::OPTION_IDENTITY_SECRET ) ? '••••••••••' : '' ); ?>" />
									<p class="description"><?php esc_html_e( 'Paste the exact EPIC_IDENTITY_SECRET configured on Vibehost. Leave this field blank to keep the saved key.', 'epic-wholesale-orders' ); ?></p>
									<?php settings_errors( self::OPTION_IDENTITY_SECRET ); ?>
								<?php endif; ?>
							</td>
						</tr>
					<?php endif; ?>
				</table>
				<?php submit_button(); ?>
			</form>

			<p>
				<?php
				printf(
					/* translators: %s: link to the WooCommerce email settings screen */
					esc_html__( 'To offer a product wholesale, open it in Products → edit and enable the "Wholesale" box (variable products: per variation). Notification emails are configured under %s.', 'epic-wholesale-orders' ),
					'<a href="' . esc_url( $email_settings_url ) . '">' . esc_html__( 'WooCommerce → Settings → Emails → EPIC: Wholesale Order', 'epic-wholesale-orders' ) . '</a>'
				);
				?>
			</p>
		</div>
		<?php
	}
}
