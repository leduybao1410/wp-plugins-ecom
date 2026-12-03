<?php
/**
 * REST routes the Next.js website's wholesale page calls (the plan's §7).
 * Every route is gated behind a shared secret (see class-settings.php) sent as
 * an `X-Epic-Secret` header, exactly like epic-account-linking /
 * epic-wholesale-inquiries. The wholesale customer is identified by the
 * `google_sub` (and fallback `email`) that the website's verified session
 * carries — this plugin never trusts a client-supplied identity OR a
 * client-supplied price: every line total is recomputed from the stored
 * wholesale price before the order is recorded.
 *
 * Routes:
 *   GET  /products?google_sub=…&email=…   eligible products (+ wholesale prices) for a whitelisted user
 *   POST /orders                          place a wholesale order
 *   GET  /orders?google_sub=…&email=…     the user's own wholesale order history
 *
 * Guarantees (see PLAN.md §5.4): creating an order NEVER reduces stock and
 * NEVER creates a shop_order — wholesale orders live only in the
 * epic_wholesale_order CPT.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Epic_Wholesale_Orders_Rest_Api {

	const NAMESPACE = 'epic-wholesale-orders/v1';

	public static function register_routes() {
		register_rest_route(
			self::NAMESPACE,
			'/products',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'list_products' ),
				'permission_callback' => array( __CLASS__, 'check_secret' ),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/orders',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'create_order' ),
				'permission_callback' => array( __CLASS__, 'check_secret' ),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/orders',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'list_orders' ),
				'permission_callback' => array( __CLASS__, 'check_secret' ),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/orders/(?P<order_id>\d+)/invoice',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'get_invoice' ),
				'permission_callback' => array( __CLASS__, 'check_secret' ),
			)
		);
	}

	/** Constant-time comparison against the secret configured in WooCommerce → Wholesale Orders. */
	public static function check_secret( \WP_REST_Request $request ) {
		$configured = Epic_Wholesale_Orders_Settings::get_shared_secret();
		if ( empty( $configured ) ) {
			return new \WP_Error( 'epic_wholesale_orders_not_configured', 'Shared secret not configured.', array( 'status' => 500 ) );
		}
		$provided = $request->get_header( 'x-epic-secret' );
		if ( empty( $provided ) || ! hash_equals( $configured, $provided ) ) {
			return new \WP_Error( 'epic_wholesale_orders_forbidden', 'Invalid or missing X-Epic-Secret header.', array( 'status' => 403 ) );
		}

		// When an identity secret is configured, a valid per-request assertion
		// is mandatory — the shared secret alone no longer proves *whose*
		// account the request is for.
		if ( '' !== self::identity_secret() && null === self::identity( $request ) ) {
			return new \WP_Error( 'epic_wholesale_orders_identity_required', 'A valid X-Epic-Identity assertion is required.', array( 'status' => 403 ) );
		}

		return true;
	}

	/** Secret used to verify the X-Epic-Identity assertion (constant or option). */
	private static function identity_secret() {
		if ( defined( 'EPIC_IDENTITY_SECRET' ) && EPIC_IDENTITY_SECRET ) {
			return (string) EPIC_IDENTITY_SECRET;
		}
		return (string) get_option( 'epic_identity_secret', '' );
	}

	/**
	 * Verify and decode the signed identity assertion.
	 *
	 * @return array{sub:string,email:string}|null
	 */
	private static function identity( \WP_REST_Request $request ) {
		$secret = self::identity_secret();
		if ( '' === $secret ) {
			return null;
		}
		$assertion = (string) $request->get_header( 'x-epic-identity' );
		if ( '' === $assertion || false === strpos( $assertion, '.' ) ) {
			return null;
		}
		$parts    = explode( '.', $assertion, 2 );
		$expected = hash_hmac( 'sha256', $parts[0], $secret );
		if ( ! hash_equals( $expected, $parts[1] ) ) {
			return null;
		}
		$json = json_decode( (string) base64_decode( strtr( $parts[0], '-_', '+/' ), true ), true );
		if ( ! is_array( $json ) || ! isset( $json['sub'], $json['ts'] ) ) {
			return null;
		}
		if ( abs( time() - (int) $json['ts'] ) > 300 ) {
			return null;
		}
		return array(
			'sub'   => sanitize_text_field( (string) $json['sub'] ),
			'email' => isset( $json['email'] ) ? strtolower( sanitize_email( (string) $json['email'] ) ) : '',
		);
	}

	/**
	 * Resolve the identity to a WP user. Primary path: the epic-account-linking
	 * accounts table (google_sub → wc_customer_id). Fallback: a WP user by
	 * email (covers accounts not created through Google sign-in).
	 *
	 * @param string $google_sub
	 * @param string $email
	 * @return \WP_User|null
	 */
	public static function resolve_customer( $google_sub, $email ) {
		global $wpdb;

		$user_id = 0;

		if ( '' !== (string) $google_sub ) {
			$accounts_table = $wpdb->prefix . 'epic_accounts';
			$table_exists   = (bool) $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $accounts_table ) );
			if ( $table_exists ) {
				$row = $wpdb->get_row(
					$wpdb->prepare(
						"SELECT wc_customer_id FROM {$accounts_table} WHERE google_sub = %s", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- table name is derived from $wpdb->prefix, not user input.
						(string) $google_sub
					),
					ARRAY_A
				);
				if ( $row && ! empty( $row['wc_customer_id'] ) ) {
					$user_id = (int) $row['wc_customer_id'];
				}
			}
		}

		if ( ! $user_id && '' !== (string) $email ) {
			$user = get_user_by( 'email', (string) $email );
			if ( $user ) {
				$user_id = (int) $user->ID;
			}
		}

		return $user_id ? get_userdata( $user_id ) : null;
	}

	// ------------------------------------------------------------------
	// GET /products
	// ------------------------------------------------------------------

	private static function signed_customer( $request ) {
		$identity = self::identity( $request );
		if ( ! $identity || '' === $identity['sub'] || ! Epic_Wholesale_Price_List::normalize_email( $identity['email'] ) ) {
			return new WP_Error( 'verified_identity_required', 'A verified session is required.', array( 'status' => 403 ) );
		}
		// A price list can be configured before the Google account is linked.
		$customer = self::resolve_customer( $identity['sub'], '' );
		if ( ! $customer ) {
			return new WP_Error( 'account_link_required', 'Please sign in again to link your account.', array( 'status' => 403 ) );
		}
		return array( $customer, $identity['email'] );
	}

	public static function list_products( \WP_REST_Request $request ) {
		$identity = self::signed_customer( $request );
		if ( is_wp_error( $identity ) ) {
			return $identity;
		}
		$prices = Epic_Wholesale_Price_List::read( $identity[1] );
		if ( ! $prices ) {
			return new WP_Error( 'wholesale_unavailable', 'No wholesale price list is assigned.', array( 'status' => 403 ) );
		}
		$products = array();
		foreach ( $prices as $id => $price ) {
			$product = Epic_Wholesale_Price_List::eligible_product( $id );
			if ( ! $product ) {
				continue;
			}
			$products[] = array(
				'id'           => $id,
				'name'         => $product->get_name(),
				'sku'          => $product->get_sku(),
				'price_per_kg' => $price,
				'stock_quantity' => $product->managing_stock() ? $product->get_stock_quantity() : null,
			);
		}
		return rest_ensure_response( array(
			'products' => $products,
			'revision' => Epic_Wholesale_Price_List::revision( $prices ),
		) );
	}

	// ------------------------------------------------------------------
	// POST /orders
	// ------------------------------------------------------------------

	public static function create_order( \WP_REST_Request $request ) {
		$identity = self::signed_customer( $request );
		if ( is_wp_error( $identity ) ) {
			return $identity;
		}
		list( $customer, $email ) = $identity;
		$body = $request->get_json_params();
		$raw_items = $body['items'] ?? null;
		$token = $body['request_id'] ?? null;
		$revision = $body['revision'] ?? null;
		if ( ! is_array( $raw_items ) || ! $raw_items || count( $raw_items ) > 500 ||
			! is_string( $token ) || ! wp_is_uuid( $token, 4 ) || ! is_string( $revision ) ) {
			return new WP_Error( 'invalid_order', 'Invalid wholesale order.', array( 'status' => 400 ) );
		}
		$note = is_string( $body['note'] ?? null ) ? sanitize_textarea_field( $body['note'] ) : '';
		$request_hash = hash( 'sha256', wp_json_encode( array( $revision, $raw_items, $note ) ) );
		$key = 'epic_wo_request_' . hash( 'sha256', $customer->ID . ':' . $token );
		$receipt = get_option( $key );
		if ( $receipt ) {
			if ( hash_equals( $receipt['hash'], $request_hash ) && ! empty( $receipt['id'] ) ) {
				$order = Epic_Wholesale_Orders_Store::get_order( $receipt['id'] );
				if ( $order && $order['customer_user_id'] === (int) $customer->ID ) {
					return rest_ensure_response( self::serialize_order( $order ) );
				}
			}
			return new WP_Error( 'order_request_conflict', 'This order request is already recorded or in progress.', array( 'status' => 409 ) );
		}
		$prices = Epic_Wholesale_Price_List::read( $email );
		$changed = new WP_Error( 'wholesale_catalog_changed', 'Review the updated wholesale prices before sending.', array( 'status' => 409 ) );
		if ( ! hash_equals( Epic_Wholesale_Price_List::revision( $prices ), $revision ) ) {
			return $changed;
		}
		$items = array();
		foreach ( $raw_items as $item ) {
			$id = $item['product_id'] ?? null;
			$grams = $item['weight_grams'] ?? null;
			if ( ! is_int( $id ) || $id < 1 || isset( $items[ $id ] ) || ! is_int( $grams ) ||
				$grams < 100 || $grams > 999000 || $grams % 100 ) {
				return new WP_Error( 'invalid_order_item', 'Invalid product or weight.', array( 'status' => 400 ) );
			}
			$product = isset( $prices[ $id ] ) ? Epic_Wholesale_Price_List::eligible_product( $id ) : null;
			if ( ! $product ) {
				return $changed;
			}
			$items[ $id ] = array(
				'product_id'   => $id,
				'name'         => $product->get_name(),
				'sku'          => $product->get_sku(),
				'quantity'     => $grams / 1000,
				'weight_grams' => $grams,
				'unit_price'   => $prices[ $id ],
				'line_total'   => Epic_Wholesale_Price_List::line_total( $prices[ $id ], $grams ),
			);
		}
		if ( ! Epic_Wholesale_Price_List::insert_option( $key, array( 'hash' => $request_hash ) ) ) {
			return new WP_Error( 'order_request_conflict', 'This order request is already in progress.', array( 'status' => 409 ) );
		}
		$order_id = Epic_Wholesale_Orders_Store::create_order(
			$customer->ID, array_values( $items ), $note, $customer->display_name, $email, '', '', 0, false, true
		);
		if ( ! $order_id ) {
			delete_option( $key );
			return new WP_Error( 'order_create_failed', 'Could not save the wholesale order.', array( 'status' => 500 ) );
		}
		update_option( $key, array( 'hash' => $request_hash, 'id' => $order_id ), false );
		$order = Epic_Wholesale_Orders_Store::get_order( $order_id );
		do_action( 'epic_wholesale_order_created', $order );
		return new \WP_REST_Response( self::serialize_order( $order ), 201 );
	}

	// ------------------------------------------------------------------
	// GET /orders
	// ------------------------------------------------------------------

	public static function list_orders( \WP_REST_Request $request ) {
		$identity = self::signed_customer( $request );
		if ( is_wp_error( $identity ) ) {
			return $identity;
		}
		$customer = $identity[0];

		$orders = array();
		foreach ( Epic_Wholesale_Orders_Store::get_customer_orders( $customer->ID ) as $order ) {
			$orders[] = self::serialize_order( $order );
		}

		return new \WP_REST_Response( array( 'orders' => $orders ), 200 );
	}

	/**
	 * Serves an order's invoice (uploaded by the admin on the order's edit
	 * screen) to the order's OWNER only — resolved via the verified session
	 * identity, never via a guessable/shared URL. Returns the file contents
	 * base64-encoded so the Next.js route handler can stream it to the browser.
	 */
	public static function get_invoice( \WP_REST_Request $request ) {
		$identity = self::signed_customer( $request );
		if ( is_wp_error( $identity ) ) {
			return $identity;
		}
		$customer = $identity[0];

		$order = Epic_Wholesale_Orders_Store::get_order( (int) $request->get_param( 'order_id' ) );
		if ( ! $order || (int) $order['customer_user_id'] !== (int) $customer->ID ) {
			// 404 both for "no such order" and "not your order" — never reveal
			// an order the caller has no access to.
			return new \WP_Error( 'epic_wholesale_orders_invoice_not_found', 'No invoice available.', array( 'status' => 404 ) );
		}

		$attachment_id = (int) $order['invoice_attachment_id'];
		$file          = $attachment_id ? get_attached_file( $attachment_id ) : false;
		if ( ! $file || ! file_exists( $file ) ) {
			return new \WP_Error( 'epic_wholesale_orders_invoice_not_found', 'No invoice available.', array( 'status' => 404 ) );
		}

		return new \WP_REST_Response(
			array(
				'filename'   => $attachment_id ? get_the_title( $attachment_id ) : basename( $file ),
				'mime'       => $attachment_id ? (string) get_post_mime_type( $attachment_id ) : 'application/octet-stream',
				'data_base64' => base64_encode( (string) file_get_contents( $file ) ),
			),
			200
		);
	}

	// ------------------------------------------------------------------
	// Serialization
	// ------------------------------------------------------------------

	/** Map the internal prefixed post status to a short, stable key for the front-end. */
	private static function short_order_status( $post_status ) {
		switch ( $post_status ) {
			case Epic_Wholesale_Orders_Store::STATUS_APPROVED:
				return 'approved';
			case Epic_Wholesale_Orders_Store::STATUS_DONE:
				return 'done';
			case Epic_Wholesale_Orders_Store::STATUS_UNAPPROVED:
			case Epic_Wholesale_Orders_Store::STATUS_CANCELLED:
				return 'unapproved';
			case Epic_Wholesale_Orders_Store::STATUS_PENDING:
			default:
				return 'pending';
		}
	}

	private static function serialize_order( array $order ) {
		return array(
			'id'             => $order['id'],
			'order_number'   => $order['order_number'],
			'date_created'   => $order['date_created'],
			'order_status'   => self::short_order_status( $order['order_status'] ),
			'payment_status' => $order['payment_status'],
			'subtotal'       => $order['subtotal'],
			'vat'            => $order['vat'],
			'cancel_reason'  => $order['cancel_reason'],
			'level_name'     => $order['level_name'],
			'is_vip'         => ! empty( $order['is_vip'] ),
			'priced'         => ! empty( $order['priced'] ),
			'has_invoice'    => ! empty( $order['has_invoice'] ),
			'items'          => $order['items'],
			'note'           => $order['note'],
			'total'          => $order['total'],
		);
	}
}
