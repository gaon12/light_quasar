(() => {
  "use strict";

  const factoryName = "__qzlCreatePreservingOptimizer";
  const createOptimizer = globalThis[factoryName];

  try {
    delete globalThis[factoryName];

    if (typeof createOptimizer !== "function") return;
    createOptimizer({ document, window }).start();
  } catch {
    // Preservation is the hard requirement: an unsupported page stays untouched.
  }
})();
