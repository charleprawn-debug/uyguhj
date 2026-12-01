# Browser interface and local-data update

## Interface

- Shared Material 3 color tokens: charcoal surfaces, violet accent, mint
  secondary status, readable light mode and system-following mode.
  The account/profile portal uses the dark palette; each browser profile can
  select its own system/dark/light chrome appearance.
- Rebuilt start page, focused address/search bar with explicit refresh/stop,
  connection details and a compact navigation dock.
- Bottom sheets for tab cards, searchable bookmarks/history, quick actions,
  connection details and settings. Interactive icon buttons use Material touch
  targets and accessibility descriptions; scrolling and IME insets are handled.
- Bookmarks/history show titles and domains, recent visits show timestamps,
  deletion from the library offers Undo, and clearing history or site data
  requires an explicit confirmation.
- Settings select DuckDuckGo (default), Google or Brave Search, tab restoration
  and automatic history recording. Explicit URLs retain their original
  destination. Appearance changes affect application chrome, not arbitrary
  websites.
- Profile dashboard search, responsive metadata chips, stateful save buttons,
  unsaved-form confirmation and clear account sign-out semantics.
  A proxy probe cannot apply stale results after its connection fields change.

## Local-data guarantees and limits

`BrowserLibrary` stores title/URL/time records for bookmarks and history,
normal-tab URL/title snapshots, selected normal-tab index, and profile-local
preferences. Data is under the same app-private hashed profile directory as
Gecko, in `browser-library-v1.json`. Android backup remains disabled.

`BrowserLibraryStore` uses Android AtomicFile: a previous version is retained
until the replacement commits. Writes run on one serialized background
executor and navigation updates are debounced. Explicit actions/backgrounding
queue immediate snapshots; controlled engine shutdown flushes the queue for
up to two seconds before termination. Saving failures are surfaced in a
persistent warning banner rather than being treated as confirmed saves.
An abrupt OS kill or power loss can lose the newest in-memory changes; this
is not a zero-data-loss claim.

The codec rejects cross-profile data and unsupported versions. Malformed
top-level saved data fails loading rather than silently being overwritten.
Unsafe/executable/local-file URLs cannot enter library records or restored
tabs. Titles, list counts and file size are bounded. History retains the 500
most recent unique URLs, updating the timestamp/title when a page is visited
again. Existing bookmarks are not silently evicted when adding at the
500-bookmark limit.

Legacy bookmark/history StringSets are imported without inventing visit
timestamps; their original ordering was never stored. Legacy keys are removed
only after a successful atomic save. Cookies, IndexedDB, localStorage and
site login sessions remain Gecko-managed in each existing profile: this
change does not replace them or promise cloud synchronization.

## Tabs and private mode

Restoration excludes private tab URLs and titles in the domain model itself,
not only in the UI. Only normal-tab snapshots are serialized. Restored tabs
keep native sessions unopened until selected: only the selected tab, and then
background tabs when explicitly selected, open an engine session and navigate.
The privacy extension startup barrier still precedes restoration.

Private tab visits do not enter history. Explicitly choosing to bookmark a
private page **does** save that page, as the user's deliberate action. Private
mode is not anonymous networking and does not erase pre-existing normal data.
Disabling history stops future recording without silently deleting old visits.
Disabling restoration clears the saved tab snapshot but does not close live
tabs.

## Clearing and deleting

- Clear history removes only visit records.
- Clear browsing data closes that profile's tabs, waits for Gecko's clear
  result, then clears local history/session snapshots. Bookmarks are preserved
  unless the user checks the additional deletion option. The privacy identity
  and other profiles are retained.
- Delete profile first closes the engine and runs a non-exported, standard
  launch-mode cleanup result activity. The portal removes profile settings
  only after receiving successful directory/preferences deletion. A failed
  cleanup retains the entry for retry. If settings deletion fails after
  cleanup, the UI reports that partial outcome instead of pretending success.
- Proxy credentials remain encrypted with Android Keystore. Profile list
  saves now check durable SharedPreferences commit on an IO dispatcher.
  Corrupt/undecryptable profile rows are not silently filtered out and
  overwritten. Account logout does not delete local browsing profiles.

Library/history files are app-private, **not additionally encrypted** by this
change. No credentials are added to library state. Device compromise/root is
outside this storage model. There is no cloud backup/export/import/download
manager implementation or implied support.

## Verification

The new BrowserLibraryTest covers chronology, deterministic eviction,
de-duplication, Unicode round trips, selected-tab restoration, invalid
versions/profile keys, private-tab exclusion, unsafe URLs, settings fallbacks,
legacy metadata and search routing. Existing identity, policy, environment
and proxy tests remain relevant. CI runs JS contract tests, Android lint,
unit tests and debug APK assembly.

`BrowserInterfaceTest` additionally renders the production address bar, start
page, navigation dock and auth form on an Android emulator, using deterministic
local fixture data without account/network calls. It checks search/settings
callbacks, accessible navigation labels and editable login fields, and captures
dark/light home and account screenshots. This tests the actual composables,
not a web/HTML reconstruction; it does not instantiate the Gecko controller or
prove end-to-end network/session behavior. The separate interface workflow
uses an x86_64-only test build via `-PbrowserTestAbi=x86_64`; normal APK output
remains arm64-v8a and armeabi-v7a.

Required device acceptance checks, not replaced by JVM/CI success:

1. Small/large screens, landscape, large Android fonts, RTL, keyboard,
   TalkBack, gesture navigation, light/dark mode and modal sheet/back behavior.
2. Bookmark, search, remove/Undo, clear history and restart the engine. Verify
   title/time order and that migrated legacy entries remain accessible.
3. Restore several normal tabs and confirm only the selected page loads;
   ensure private URLs/titles do not appear in the saved JSON or after restart.
4. Kill the process during a write, test low disk space/corrupt data, and
   verify recovery/warnings without another profile being affected.
5. Save/edit/delete a proxy profile, cancel a dirty editor, sign out/in,
   change proxy fields during a probe, and verify stale results are ignored.
6. Exercise successful/failed profile cleanup and cookie/IndexedDB clearing.
   Ensure the profile entry remains available after a failed cleanup.
