// Which names are one group of the cast: one rule for the server, which keys a group's ensemble by it, and the Cast page, which lists a group's members together by it.

/**
 * The key of a group's ensemble (its session is `ensemble:<key>`): its name normalised (NFKC) and in lower case, every letter, mark and
 * digit of any script kept, and anything else as `-`; so names that differ in a letter outside a to z stay two groups.
 */
export function groupKey(name: string): string {
  return name.trim().normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "-");
}
