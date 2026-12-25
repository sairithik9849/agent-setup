// Keeps Herdr's light app icon while macOS uses the Dark icon style, which darkens every app's own
// icon but leaves custom ones alone. An update replaces the whole app and its custom icon with it, and
// Herdr then starts again, so checking once per start is enough.
// It has to run inside Herdr: macOS's App Management stops a launchd job from changing the app.
import { View, div } from "gpui-kit";
import { appHome, checking, exec, home, notify, window } from "herdr";

export default class LightIcon extends View {
  init(_props, cx) {
    if (checking() || window()?.platform !== "macos") return;
    cx.spawn(async () => {
      try {
        const r = await exec("/usr/bin/osascript", ["-l", "JavaScript", `${appHome()}/mods/light-icon/set-icon.jxa`, `${home()}/Applications/Herdr.app`]);
        if (r.code !== 0) throw new Error(r.stderr.trim());
      } catch (e) {
        notify({ title: "Couldn't set Herdr's light icon", body: String(e), level: "warning" });
      }
    });
  }

  render() { return div(); }
}
