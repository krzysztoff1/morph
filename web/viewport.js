// One answer to "is this a small screen?" for the whole page, so the bar, the board and the sheets switch together.
// Compact: a phone in portrait or landscape, or a narrow window. Touch: no hover, a finger for a pointer.
import { reactive } from "/vendor/vue.js";

const COMPACT = "(max-width: 760px), (max-height: 500px) and (max-width: 1000px)";
const TOUCH = "(hover: none) and (pointer: coarse)";
const watch = (query, key) => {
  const list = window.matchMedia(query);
  list.addEventListener("change", (event) => { viewport[key] = event.matches; });
  return list.matches;
};

export const viewport = reactive({ compact: false, touch: false });
viewport.compact = watch(COMPACT, "compact");
viewport.touch = watch(TOUCH, "touch");
