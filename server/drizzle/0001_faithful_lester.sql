CREATE TABLE "pko_category_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"match_pattern" text NOT NULL,
	"category" text NOT NULL,
	"direction" text,
	"is_excluded" boolean,
	"clean_merchant_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pko_sync_status" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"session_id" text,
	"account_uid" text,
	"account_iban_masked" text,
	"currency" text DEFAULT 'PLN' NOT NULL,
	"aspsp_name" text DEFAULT 'PKO Bank Polski' NOT NULL,
	"consent_valid_until" timestamp with time zone,
	"pending_auth_state" text,
	"latest_balance" numeric(18, 2),
	"latest_balance_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_sync_status" text DEFAULT 'never_synced' NOT NULL,
	"last_sync_message" text,
	"last_synced_date_from" text
);
--> statement-breakpoint
CREATE TABLE "pko_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"booking_date" text NOT NULL,
	"value_date" text,
	"amount" numeric(18, 2) NOT NULL,
	"signed_amount" numeric(18, 2) NOT NULL,
	"currency" text DEFAULT 'PLN' NOT NULL,
	"credit_debit_indicator" text NOT NULL,
	"direction" text NOT NULL,
	"category" text NOT NULL,
	"merchant_name" text NOT NULL,
	"raw_counterparty" text,
	"raw_remittance" text NOT NULL,
	"counterparty_account" text,
	"balance_after" numeric(18, 2),
	"is_excluded" boolean DEFAULT false NOT NULL,
	"is_manual_override" boolean DEFAULT false NOT NULL,
	"is_recurring" boolean DEFAULT false NOT NULL,
	"ai_confidence" real,
	"user_note" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pko_tx_booking_date_idx" ON "pko_transactions" USING btree ("booking_date");--> statement-breakpoint
CREATE INDEX "pko_tx_category_idx" ON "pko_transactions" USING btree ("category");--> statement-breakpoint
CREATE INDEX "pko_tx_direction_idx" ON "pko_transactions" USING btree ("direction");--> statement-breakpoint
CREATE INDEX "pko_tx_merchant_name_idx" ON "pko_transactions" USING btree ("merchant_name");