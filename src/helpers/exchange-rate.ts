/**
 * Exchange rate written inside the currency reference (#55, #57).
 *
 * `exchangeRate` / `exchangeRateAmount` of invoices and order documents are
 * write parameters of their own, but Money S3 takes them only inside
 * `currency` (CurrencyRefInput), i.e. together with `currencyCode`. Without it
 * the builders would drop them silently: create_* refuses them, update_*
 * compares them with the stored record.
 */

import type { StoredCheck } from "./update-guard.js";
import { matchesStored } from "./unknown-keys.js";

/**
 * Values of the domestic currency that get_* returns for a document without a
 * foreign currency (`exchangeRate` / `exchangeRateAmount` are non-null in the
 * schema; `currency` is then empty, so the copy carries no `currencyCode`).
 * Accepted without currencyCode only on create_* — an update compares with the
 * stored record instead (exchangeRateCheckForUpdate()).
 */
export const DOMESTIC_RATE_VALUES: ReadonlySet<number> = new Set([0, 1]);

const RATE_FIELDS = ["exchangeRate", "exchangeRateAmount"] as const;

export interface RateParams {
  currencyCode?: string;
  exchangeRate?: number;
  exchangeRateAmount?: number;
}

function rateWithoutCurrencyMessage(given: readonly string[]): string {
  return (
    `${given.join(" a ")} se ${given.length === 1 ? "zapisuje" : "zapisují"} jen spolu s currencyCode (kurz patří k měně) — nic se neodeslalo. ` +
    "Zadej i currencyCode (kód měny, např. EUR), nebo kurz vynech. Kopie z get_* nese měnu v currency.code."
  );
}

/**
 * create_*: `exchangeRate` / `exchangeRateAmount` are written only inside the
 * currency reference, i.e. together with `currencyCode`. Without it the builder
 * would drop them silently — refuse instead (#55), nothing is sent.
 * Domestic-currency values (0 or 1), which a get_* copy of an document in CZK
 * carries, mean „no foreign rate" and are left out.
 */
export function exchangeRateWithoutCurrency(params: RateParams): string | undefined {
  if (params.currencyCode !== undefined) return undefined;
  const given = RATE_FIELDS.filter(
    (k) => params[k] !== undefined && !DOMESTIC_RATE_VALUES.has(params[k] as number),
  );
  return given.length === 0 ? undefined : rateWithoutCurrencyMessage(given);
}

/**
 * update_*: a rate without `currencyCode` is compared with the stored record
 * (decision 17, #55) — equal → left out (a get_* copy), different → refused,
 * so a change of the rate (e.g. 100 → 1 on a foreign-currency invoice) is never
 * dropped silently. No 0/1 exception here: the stored value decides.
 */
export function exchangeRateCheckForUpdate(params: RateParams): StoredCheck | undefined {
  if (params.currencyCode !== undefined) return undefined;
  const given = RATE_FIELDS.filter((k) => params[k] !== undefined);
  if (given.length === 0) return undefined;
  return {
    select: RATE_FIELDS.join(" "),
    check: (record) => {
      const differing = given.filter((k) => !matchesStored(params[k], record?.[k]));
      if (differing.length === 0) return undefined;
      const shown = differing.map((k) => `${k} (uloženo ${JSON.stringify(record?.[k] ?? null)}, zadáno ${JSON.stringify(params[k])})`);
      return `Kurz se liší od uloženého: ${shown.join(", ")}. ${rateWithoutCurrencyMessage(differing)}`;
    },
  };
}

/** Currency reference of the builders: `{ code, exchangeRate?, exchangeRateAmount? }`, undefined without currencyCode. */
export function buildCurrencyRef(params: RateParams): Record<string, unknown> | undefined {
  if (params.currencyCode === undefined) return undefined;
  const currency: Record<string, unknown> = { code: params.currencyCode };
  if (params.exchangeRate !== undefined) currency.exchangeRate = params.exchangeRate;
  if (params.exchangeRateAmount !== undefined) currency.exchangeRateAmount = params.exchangeRateAmount;
  return currency;
}
