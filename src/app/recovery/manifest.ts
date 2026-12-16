// 5.resiliency. Ignore only Lumiverse's top-level HOST_RESERVED_MANIFEST_FIELDS.
// Keep nested names and the extension's declared entry points.
export function installedFields(value: Record<string, unknown>) {
  const {
    frontend_cache_key, frontend_widget_cache_key, frontend_assets_cache_key,
    frontend_assets_entry, frontend_assets_widget_entry, ...installed
  } = value;
  return installed;
}
