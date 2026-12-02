import { useEffect, useRef, useState } from "react";

type FacebookSdk = {
  init: (options: Record<string, unknown>) => void;
  login: (callback: (response: { authResponse?: { code?: string } }) => void, options: Record<string, unknown>) => void;
};

// Meta Embedded Signup: the popup reports the chosen account and number by postMessage, and FB.login returns
// a short-lived code that the server exchanges for the business's token. Both must arrive before we connect.
export function useEmbeddedSignup(signup: { appId: string; configId: string; version: string } | null, onDone: (data: Record<string, string>) => void) {
  const pending = useRef<{ code?: string; wabaId?: string; phoneNumberId?: string }>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)?facebook\.com$/.test(event.origin)) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (data.event === "FINISH" || data.event === "FINISH_ONLY_WABA") {
          pending.current.wabaId = String(data.data?.waba_id ?? "");
          pending.current.phoneNumberId = String(data.data?.phone_number_id ?? "");
        } else if (data.event === "CANCEL") {
          setError("Signup was cancelled before it finished.");
        }
        finish();
      } catch {
        // Other Facebook messages aren't JSON; ignore them.
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });

  function finish() {
    const { code, wabaId, phoneNumberId } = pending.current;
    if (!code || !wabaId || !phoneNumberId) return;
    pending.current = {};
    onDone({ intent: "connect-signup", code, wabaId, phoneNumberId });
  }

  async function start() {
    if (!signup) return;
    setError(null);
    const sdk = () => (window as unknown as { FB?: FacebookSdk }).FB;
    if (!sdk()) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://connect.facebook.net/en_US/sdk.js";
        script.async = true;
        script.crossOrigin = "anonymous";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("sdk"));
        document.head.appendChild(script);
      }).catch(() => setError("Couldn't load Facebook. Check your connection or ad blocker and try again."));
      const fb = sdk();
      if (!fb) return;
      fb.init({ appId: signup.appId, autoLogAppEvents: true, xfbml: false, version: signup.version });
    }
    sdk()!.login((response) => {
      if (!response.authResponse?.code) return setError("Signup didn't finish. Try again.");
      pending.current.code = response.authResponse.code;
      finish();
    }, {
      config_id: signup.configId,
      response_type: "code",
      override_default_response_type: true,
      extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
    });
  }
  return { start, error };
}
