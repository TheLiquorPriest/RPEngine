// The authenticated manifest response adds these two bundle cache hints.
// Keep every installed field, including nested names and declared entry points.
export function installedFields(value: Record<string, unknown>) {
  const { frontend_cache_key, frontend_widget_cache_key, ...installed } = value;
  return installed;
}
