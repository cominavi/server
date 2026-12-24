import type { SiteLocale } from "../site-locale";
import { en } from "./en";
import { ja } from "./ja";
import { ko } from "./ko";
import type { SiteCopy } from "./types";
import { zhHans } from "./zh-Hans";
import { zhHant } from "./zh-Hant";

export type { SiteCopy } from "./types";

export const siteCopy: Record<SiteLocale, SiteCopy> = {
  ja,
  en,
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
  ko,
};
