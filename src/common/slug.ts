/**
 * Same rule as the hungrezy_slug() SQL function in the catalogue migration:
 * lower case, every run of other characters becomes one hyphen.
 * "Sushi Bars" -> "sushi-bars", "Coffee & Tea" -> "coffee-tea".
 */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
