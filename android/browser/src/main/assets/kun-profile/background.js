/* Register configuration synchronously with each document, before native navigation is enabled. */
"use strict";
let registration;
let initializing = false;
let initialized = false;
let attempts = 0;
let trackerListener;
const MAX_ATTEMPTS = 60;

async function initializeProfile() {
  if (initializing || initialized || attempts >= MAX_ATTEMPTS) return;
  attempts++;
  initializing = true;
  let stage = "configuration";
  try {
    const config = await browser.runtime.sendNativeMessage("kun.browser", { action: "profile-environment" });
    if (!config || config.version !== 1) throw new Error("Missing profile identity");
    if (config.trackerBlockingEnabled === true) {
      stage = "tracker-rules";
      const response = await fetch(browser.runtime.getURL("tracker-rules.txt"));
      if (!response.ok) throw new Error("Local tracker rules unavailable");
      const rules = await response.text();
      const parsed = KunTrackerShield.parseList(rules);
      stage = "tracker-api";
      trackerListener = KunTrackerShield.install(parsed, browser.webRequest);
    }
    stage = "registration";
    registration = await browser.contentScripts.register({
      matches: ["http://*/*", "https://*/*"],
      allFrames: true,
      matchAboutBlank: true,
      runAt: "document_start",
      js: [
        { code: `var kunProfileEnvironment = ${JSON.stringify(config)};` },
        { file: "/profile.js" },
      ],
    });
    stage = "acknowledgment";
    const acknowledgment = await browser.runtime.sendNativeMessage("kun.browser", { action: "privacy-ready" });
    if (!acknowledgment || acknowledgment.ready !== true) throw new Error("Native privacy startup failed");
    initialized = true;
  } catch (error) {
    if (stage !== "configuration") {
      await browser.runtime.sendNativeMessage("kun.browser", {
        action: "privacy-startup-error", stage, reason: error && error.name,
      }).catch(() => {});
    }
    // Native delegate installation can follow background startup (and private-mode restart).
    // Do not register twice or enable browsing on partial initialization.
    if (registration) {
      await registration.unregister().catch(() => {});
      registration = undefined;
    }
    if (trackerListener && browser.webRequest && browser.webRequest.onBeforeRequest) {
      browser.webRequest.onBeforeRequest.removeListener(trackerListener);
      trackerListener = undefined;
    }
    if (attempts < MAX_ATTEMPTS) setTimeout(initializeProfile, 250);
  } finally {
    initializing = false;
  }
}
initializeProfile();
