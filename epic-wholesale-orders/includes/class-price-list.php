<?php
/**
 * Customer-specific wholesale prices keyed by verified email.
 */

defined( 'ABSPATH' ) || exit;

final class Epic_Wholesale_Price_List {
	const VAT_PERCENT = 8;

	public static function normalize_email( $email ) {
		$email = strtolower( trim( (string) $email ) );
		return is_email( $email ) ? $email : '';
	}

	public static function option_name( $email ) {
		return 'epic_woo_wholesale_prices_' . hash( 'sha256', self::normalize_email( $email ) );
	}

	public static function read( $email ) {
		if ( '' === self::normalize_email( $email ) ) {
			return array();
		}
		$record = get_option( self::option_name( $email ), array() );
		return isset( $record['prices'] ) && is_array( $record['prices'] ) ? $record['prices'] : array();
	}

	public static function revision( array $prices ) {
		ksort( $prices, SORT_NUMERIC );
		return hash( 'sha256', wp_json_encode( $prices ) );
	}

	public static function insert_option( $name, array $record ) {
		global $wpdb;
		$inserted = $wpdb->query( $wpdb->prepare(
			"INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')",
			$name, maybe_serialize( $record )
		) );
		if ( 1 === $inserted ) {
			wp_cache_delete( 'notoptions', 'options' );
		}
		return 1 === $inserted;
	}

	public static function save( $email, array $prices, $expected_revision ) {
		global $wpdb;

		$email = self::normalize_email( $email );
		if ( '' === $email || count( $prices ) > 500 || ! is_string( $expected_revision ) ) {
			return new WP_Error( 'invalid_price_list', 'Invalid wholesale price list.', array( 'status' => 400 ) );
		}
		$clean = array();
		foreach ( $prices as $product_id => $price ) {
			if ( ! is_int( $product_id ) || $product_id < 1 || ! is_int( $price ) || $price < 1 || $price > 1000000000 ) {
				return new WP_Error( 'invalid_price', 'Each product requires a positive whole VND price per kg.', array( 'status' => 400 ) );
			}
			$clean[ $product_id ] = $price;
		}
		ksort( $clean, SORT_NUMERIC );

		$name = self::option_name( $email );
		$previous = get_option( $name, false );
		$old_prices = is_array( $previous ) ? $previous['prices'] : array();
		$conflict = new WP_Error( 'revision_conflict', 'Reload the price list before saving.', array( 'status' => 409 ) );
		if ( ! hash_equals( self::revision( $old_prices ), $expected_revision ) ) {
			return $conflict;
		}
		foreach ( $clean as $product_id => $price ) {
			if ( ( $old_prices[ $product_id ] ?? null ) !== $price && ! self::eligible_product( $product_id ) ) {
				return new WP_Error( 'invalid_product', 'Select a published WooCommerce parent product.', array( 'status' => 400 ) );
			}
		}

		$record = array( 'email' => $email, 'prices' => $clean );
		if ( false === $previous ) {
			return self::insert_option( $name, $record ) ? $clean : $conflict;
		}
		if ( $previous === $record ) {
			return $clean;
		}

		$updated = $wpdb->update(
			$wpdb->options,
			array( 'option_value' => maybe_serialize( $record ) ),
			array( 'option_name' => $name, 'option_value' => maybe_serialize( $previous ) )
		);
		wp_cache_delete( $name, 'options' );
		if ( false === $updated ) {
			return new WP_Error( 'price_list_write_failed', 'Could not save the wholesale price list.', array( 'status' => 500 ) );
		}
		return 1 === $updated ? $clean : $conflict;
	}

	public static function eligible_product( $product_id ) {
		$product = wc_get_product( $product_id );
		return $product && ! $product->is_type( 'variation' ) && 'publish' === $product->get_status()
			? $product
			: null;
	}

	public static function line_total( $price_per_kg, $grams ) {
		return intdiv( $price_per_kg * $grams + 500, 1000 );
	}

	public static function vat( $subtotal ) {
		return intdiv( $subtotal * self::VAT_PERCENT + 50, 100 );
	}
}
