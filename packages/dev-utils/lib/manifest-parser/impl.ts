import type { Manifest, ManifestParserInterface } from './types.js';

export const ManifestParserImpl: ManifestParserInterface = {
  convertManifestToString: (manifest, isFirefox) => {
    if (isFirefox) {
      manifest = convertToFirefoxCompatibleManifest(manifest);
    }

    return JSON.stringify(manifest, null, 2);
  },
};

export const convertToFirefoxCompatibleManifest = (manifest: Manifest) => {
  const manifestCopy = {
    ...manifest,
  } as { [key: string]: unknown };

  // Firefox MV2 gives us a persistent background page so SSE/WebSocket MCP connections
  // never get suspended on idle, and host permissions are granted automatically on install.
  manifestCopy.manifest_version = 2;

  if (manifest.background?.service_worker) {
    manifestCopy.background = {
      scripts: [manifest.background.service_worker],
      persistent: true,
      type: 'module',
    };
  }
  if (manifest.options_page) {
    manifestCopy.options_ui = {
      page: manifest.options_page,
      browser_style: false,
    };
  }
  manifestCopy.content_security_policy = "script-src 'self'; object-src 'self'";

  const basePermissions = ((manifestCopy.permissions as string[]) ?? []).filter(value => value !== 'sidePanel');
  const hostPermissions = (manifest.host_permissions as string[]) ?? [];
  const localMcpHosts = ['http://localhost/*', 'http://127.0.0.1/*', 'https://localhost/*', 'https://127.0.0.1/*'];
  manifestCopy.permissions = Array.from(new Set([...basePermissions, ...hostPermissions, ...localMcpHosts]));

  if (manifest.optional_host_permissions?.length) {
    const existingOptional = (manifestCopy.optional_permissions as string[]) ?? [];
    manifestCopy.optional_permissions = Array.from(
      new Set([...existingOptional, ...manifest.optional_host_permissions]),
    );
  }

  if (Array.isArray(manifest.web_accessible_resources)) {
    const flatResources = manifest.web_accessible_resources.flatMap(entry =>
      typeof entry === 'string' ? [entry] : (entry.resources ?? []),
    );
    manifestCopy.web_accessible_resources = Array.from(new Set(flatResources));
  }

  delete manifestCopy.host_permissions;
  delete manifestCopy.optional_host_permissions;
  delete manifestCopy.options_page;
  delete manifestCopy.side_panel;
  return manifestCopy as unknown as Manifest;
};
