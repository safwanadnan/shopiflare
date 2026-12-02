// Opens the tab during the click so pop-up blockers allow it, then points it at a fresh one-time sign-in link.
export async function openInbox(next?: "channels") {
  const tab = window.open("about:blank", "_blank");
  try {
    const response = await fetch(`/app/open-inbox${next ? `?next=${next}` : ""}`, { method: "POST" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { url } = (await response.json()) as { url: string };
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
  } catch {
    tab?.close();
    shopify.toast.show("Couldn't open the inbox. Try again.", { isError: true });
  }
}
