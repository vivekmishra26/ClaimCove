import { defineConfig } from 'wxt';

/**
 * Host permissions are OPTIONAL and requested per store at runtime.
 * They are listed here only; the user grants them from the Options page when
 * they turn a store on. Nothing is requested at install time.
 *
 * Keep this list in sync with lib/stores/*.ts (each module owns its origins).
 */
const OPTIONAL_HOST_PERMISSIONS = [
  // Epic Games Store (+ public catalogue feed the free-games list comes from)
  'https://*.epicgames.com/*',
  'https://store-site-backend-static.ak.epicgames.com/*',
  // Steam
  'https://store.steampowered.com/*',
  'https://steamcommunity.com/*',
  // GOG
  'https://www.gog.com/*',
  // IndieGala
  'https://www.indiegala.com/*',
  // Prime Gaming
  'https://gaming.amazon.com/*',
  'https://www.amazon.com/*',
];

const ICONS = {
  16: 'icon/16.png',
  32: 'icon/32.png',
  48: 'icon/48.png',
  96: 'icon/96.png',
  128: 'icon/128.png',
};

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // The in-page glass card is injected on demand (see lib/inject.ts), never
  // declared in the manifest, so the install asks for no host access.
  manifest: ({ browser, manifestVersion }) => ({
    name: 'ClaimCove',
    short_name: 'ClaimCove',
    description:
      'Check and claim free games from Epic Games Store, Steam, GOG, IndieGala and Prime Gaming. Runs only in your browser.',
    version: '1.0.0',
    icons: ICONS,
    // The settings page opens as a full tab.
    options_ui: { open_in_tab: true },
    permissions:
      manifestVersion === 3
        ? ['storage', 'alarms', 'scripting']
        : ['storage', 'alarms'],
    // MV3: optional_host_permissions. MV2: optional_permissions.
    // WXT does not translate one into the other, so set both explicitly.
    ...(manifestVersion === 3
      ? { optional_host_permissions: OPTIONAL_HOST_PERMISSIONS }
      : { optional_permissions: OPTIONAL_HOST_PERMISSIONS }),
    ...(manifestVersion === 3
      ? {
          action: {
            default_title: 'ClaimCove',
            default_icon: ICONS,
          },
        }
      : {
          browser_action: {
            default_title: 'ClaimCove',
            default_icon: ICONS,
          },
        }),
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'claimcove@claimcove.local',
              strict_min_version: '115.0',
            },
          },
        }
      : {}),
  }),
});
