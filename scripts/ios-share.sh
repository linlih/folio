#!/usr/bin/env bash
# Adds the iOS extensions to the generated Xcode project: the share sheet
# extension (src-tauri/ios-share), the WidgetKit extension (src-tauri/ios-widget),
# the app's WidgetCenter reload bridge (src-tauri/ios-widget-bridge), and the shared
# App Group (group.dev.folio.app). src-tauri/gen/apple is made
# by `npx tauri ios init` and not kept in the repository, so run this after
# each init:
#
#   npx tauri ios init && scripts/ios-share.sh
#
# Running it again changes nothing. On an iPhone, signing needs an Apple
# developer team whose profiles include the App Group; the simulator needs
# none.
set -euo pipefail
cd "$(dirname "$0")/.."
SPEC=src-tauri/gen/apple/project.yml
[ -f "$SPEC" ] || { echo "No $SPEC: run npx tauri ios init first." >&2; exit 1; }
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' src-tauri/tauri.conf.json)

python3 - "$SPEC" "$VERSION" <<'PY'
import sys
path, version = sys.argv[1], sys.argv[2]
spec = open(path).read()
changed = False

def once(old, new):
    global spec, changed
    if spec.count(old) != 1:
        sys.exit(f"Unexpected project.yml (looking for {old!r}); update the iOS extensions by hand.")
    spec = spec.replace(old, new)
    changed = True

if "NSPhotoLibraryAddUsageDescription" not in spec:
    once("        LSRequiresIPhoneOS: true\n",
         "        LSRequiresIPhoneOS: true\n"
         "        NSPhotoLibraryAddUsageDescription: Save images from your notes to your photo library.\n")

# The app: the App Group, and the extensions built and embedded with it.
if "com.apple.security.application-groups: [group.dev.folio.app]" not in spec:
    once("      path: folio_iOS/folio_iOS.entitlements\n",
         "      path: folio_iOS/folio_iOS.entitlements\n"
         "      properties:\n"
         "        com.apple.security.application-groups: [group.dev.folio.app]\n")

if "- path: ../../ios-widget-bridge" not in spec:
    once("    sources:\n      - path: Sources\n      - path: Assets.xcassets\n",
         "    sources:\n      - path: Sources\n      - path: Assets.xcassets\n      - path: ../../ios-widget-bridge\n")

if "- target: folio_Share" not in spec:
    once("    dependencies:\n", "    dependencies:\n      - target: folio_Share\n")

if "- target: folio_Widget" not in spec:
    once("    dependencies:\n      - target: folio_Share\n",
         "    dependencies:\n      - target: folio_Share\n      - target: folio_Widget\n")

if not spec.endswith("\n"):
    spec += "\n"

if "folio_Share:" not in spec:
    spec += f"""  folio_Share:
    type: app-extension
    platform: iOS
    sources:
      - path: ../../ios-share
    info:
      path: folio_Share/Info.plist
      properties:
        CFBundleDisplayName: Folio
        CFBundleShortVersionString: {version}
        CFBundleVersion: "{version}"
        NSExtension:
          NSExtensionPointIdentifier: com.apple.share-services
          NSExtensionPrincipalClass: $(PRODUCT_MODULE_NAME).ShareViewController
          NSExtensionAttributes:
            NSExtensionActivationRule:
              NSExtensionActivationSupportsText: true
              NSExtensionActivationSupportsWebURLWithMaxCount: 1
    entitlements:
      path: folio_Share/folio_Share.entitlements
      properties:
        com.apple.security.application-groups: [group.dev.folio.app]
    settings:
      base:
        PRODUCT_NAME: FolioShare
        PRODUCT_BUNDLE_IDENTIFIER: dev.folio.app.share
        SWIFT_VERSION: "5.0"
        ARCHS: [arm64]
        TARGETED_DEVICE_FAMILY: "1,2"
"""
    changed = True

if "folio_Widget:" not in spec:
    spec += f"""  folio_Widget:
    type: app-extension
    platform: iOS
    sources:
      - path: ../../ios-widget
    info:
      path: folio_Widget/Info.plist
      properties:
        CFBundleDisplayName: Folio
        CFBundleShortVersionString: {version}
        CFBundleVersion: "{version}"
        NSExtension:
          NSExtensionPointIdentifier: com.apple.widgetkit-extension
    entitlements:
      path: folio_Widget/folio_Widget.entitlements
      properties:
        com.apple.security.application-groups: [group.dev.folio.app]
    settings:
      base:
        PRODUCT_NAME: FolioWidget
        PRODUCT_BUNDLE_IDENTIFIER: dev.folio.app.widget
        SWIFT_VERSION: "5.0"
        ARCHS: [arm64]
        TARGETED_DEVICE_FAMILY: "1,2"
    dependencies:
      - sdk: SwiftUI.framework
      - sdk: WidgetKit.framework
"""
    changed = True

if not changed:
    print("The share and widget extensions are already in the project.")
    sys.exit(0)

open(path, "w").write(spec)
print("Updated iOS extensions in project.yml.")
PY

(cd src-tauri/gen/apple && xcodegen generate --quiet)
