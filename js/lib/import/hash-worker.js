// SHA-256 of one photo at a time, away from the page so it stays smooth.
self.addEventListener("message", async ({ data: { id, file } }) => {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    self.postMessage({ id, hash: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") });
  } catch (error) {
    self.postMessage({ id, error: error.name || "error" });
  }
});
