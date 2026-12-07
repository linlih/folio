import type { SearchFilter } from "../bindings/commands";

/** Search scope tabs in display order: cards first, then journal, inbox, all. */
export const SEARCH_SCOPES = ["cards", "journal", "inbox", "all"] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];

export const DEFAULT_SEARCH_SCOPE: SearchScope = "cards";
export const SEARCH_SCOPE_SETTING = "search.defaultScope";

export const isSearchScope = (v: unknown): v is SearchScope =>
  typeof v === "string" && (SEARCH_SCOPES as readonly string[]).includes(v);

export function normalizeSearchScope(v: unknown): SearchScope {
  return isSearchScope(v) ? v : DEFAULT_SEARCH_SCOPE;
}

export type FilterScope = NonNullable<SearchFilter["scope"]>;
