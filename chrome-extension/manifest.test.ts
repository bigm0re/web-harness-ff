// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest, { buildBrowserSpecificSettings, buildHostPermissions, hasGaConfigured } from './manifest';
import { ManifestParser } from '../packages/dev-utils/lib/manifest-parser/index';

const envOf = (values: Record<string, string>) => (name: string) => values[name] ?? '';

test('PostHog-only builds never request the Google Analytics host', () => {
  const hasGa = hasGaConfigured(envOf({ CEB_POSTHOG_KEY: 'phc_test' }));
  assert.equal(hasGa, false);
  assert.ok(!buildHostPermissions(hasGa).includes('*://*.google-analytics.com/*'));
});

test('GA host is included only when both GA build keys are present', () => {
  assert.equal(hasGaConfigured(envOf({ CEB_GA_MEASUREMENT_ID: 'G-TEST' })), false);
  assert.equal(hasGaConfigured(envOf({ CEB_GA_API_SECRET: 'secret' })), false);

  const hasGa = hasGaConfigured(envOf({ CEB_GA_MEASUREMENT_ID: 'G-TEST', CEB_GA_API_SECRET: 'secret' }));
  assert.equal(hasGa, true);
  assert.ok(buildHostPermissions(hasGa).includes('*://*.google-analytics.com/*'));
});

test('shipped manifest uses the package version and carries no upstream admin address', () => {
  assert.equal(manifest.version_name, `v${manifest.version}`);
  assert.ok(!JSON.stringify(manifest).includes('admin@mcpsuperassistant.ai'));
});

test('Chrome builds omit browser_specific_settings entirely', () => {
  assert.deepEqual(buildBrowserSpecificSettings(false), {});
});

test('Firefox builds keep a valid project-owned gecko id without the upstream address', () => {
  const settings = buildBrowserSpecificSettings(true);
  const gecko = settings.browser_specific_settings?.gecko;
  assert.ok(gecko, 'gecko settings must be present for Firefox builds');
  assert.equal(gecko.id, 'mcp-superassistant-g@andrewngcanton-gif.github.io');
  assert.equal(gecko.strict_min_version, '109.0');
  assert.match(gecko.id, /^[^@\s]+@[^@\s]+$/);
  assert.deepEqual(gecko.data_collection_permissions.required, ['none']);
  assert.ok(!JSON.stringify(settings).includes('mcpsuperassistant.ai'));
});

test('Firefox manifest conversion produces MV2 with persistent background and optional_permissions', () => {
  const ffSource = {
    ...manifest,
    ...buildBrowserSpecificSettings(true),
  };
  const ffJson = JSON.parse(ManifestParser.convertManifestToString(ffSource, true));
  assert.equal(ffJson.manifest_version, 2);
  assert.deepEqual(ffJson.background, {
    scripts: ['background.js'],
    persistent: true,
    type: 'module',
  });
  assert.ok(Array.isArray(ffJson.permissions));
  assert.ok(ffJson.permissions.includes('storage'));
  assert.ok(ffJson.permissions.includes('scripting'));
  assert.ok(ffJson.permissions.includes('*://*.gemini.google.com/*'));
  assert.ok(ffJson.permissions.includes('http://localhost/*'));
  assert.ok(ffJson.permissions.includes('http://127.0.0.1/*'));
  assert.equal(ffJson.host_permissions, undefined);
  assert.equal(ffJson.optional_host_permissions, undefined);
  assert.deepEqual(ffJson.optional_permissions, ['<all_urls>']);
  assert.equal(typeof ffJson.content_security_policy, 'string');
  assert.ok(Array.isArray(ffJson.web_accessible_resources));
  assert.ok(ffJson.web_accessible_resources.includes('icon.svg') || ffJson.web_accessible_resources.includes('*.svg'));
});
