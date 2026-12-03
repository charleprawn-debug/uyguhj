/* global kunProfileEnvironment, exportFunction */
/* Location policy only. Fingerprinting protection belongs to the native engine:
 * never fabricate navigator, screen, WebGL or audio values in the page realm.
 */
(() => {
  "use strict";
  const cfg = kunProfileEnvironment;
  const page = window.wrappedJSObject;
  if (!page || !cfg || cfg.version !== 1 || !cfg.locationEnabled) return;
  const geo = page.Geolocation && page.Geolocation.prototype;
  const replace = (name, fn) => {
    if (!geo || typeof geo[name] !== "function") return;
    Object.defineProperty(geo, name, {
      configurable: true, writable: true, value: exportFunction(fn, page),
    });
  };
  if (cfg.locationMode === "off") {
    // Deny on the native side as well; this supplies a consistent page error.
    replace("getCurrentPosition", function (success, failure) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "Geolocation is disabled for this KUN profile.";
        setTimeout(() => failure(error), 0);
      }
    });
    replace("watchPosition", function (success, failure) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      if (typeof failure === "function") {
        const error = new page.Object();
        error.code = 1;
        error.message = "Geolocation is disabled for this KUN profile.";
        setTimeout(() => failure(error), 0);
      }
      return 0;
    });
  } else if (["custom", "resolved"].includes(cfg.locationMode) &&
             Number.isFinite(cfg.latitude) && Number.isFinite(cfg.longitude) &&
             Math.abs(cfg.latitude) <= 90 && Math.abs(cfg.longitude) <= 180) {
    let nextWatch = 1;
    const watchers = new Set();
    const deliver = (callback, id) => setTimeout(() => {
      if (id !== undefined && !watchers.has(id)) return;
      const coords = new page.Object();
      Object.assign(coords, {
        latitude: cfg.latitude, longitude: cfg.longitude, accuracy: 500,
        altitude: null, altitudeAccuracy: null, heading: null, speed: null,
      });
      const position = new page.Object();
      position.coords = coords;
      position.timestamp = Date.now();
      callback(position);
    }, 0);
    replace("getCurrentPosition", function (success) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      deliver(success);
    });
    replace("watchPosition", function (success) {
      if (typeof success !== "function") throw new page.TypeError("A callback is required.");
      const id = nextWatch++;
      watchers.add(id);
      deliver(success, id);
      return id;
    });
    replace("clearWatch", function (id) { watchers.delete(id); });
  }
})();
