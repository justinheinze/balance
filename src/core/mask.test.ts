import { expect, it } from "vitest";
import { maskDigits } from "./mask";

it.each([
  ["TRANSFER TO 000123456789", "TRANSFER TO ••••6789"],
  ["card 4242 4242 4242 4242", "card ••••4242"],
  ["routing 011-000-015", "routing ••••0015"],
  ["Phone 555-123-4567", "Phone ••••4567"],
  ["INV 1234567", "INV 1234567"], // 7 digits: kept
  ["11/03/2026 deposit", "11/03/2026 deposit"], // slashes are not separators
])("%s", (input, expected) => expect(maskDigits(input)).toBe(expected));
