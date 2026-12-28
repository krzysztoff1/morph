// "/" on a block. Which block does the key belong to, and is the person typing somewhere else?
const FIELDS = /^(TEXTAREA|SELECT)$/;
// A slider, a switch or a button in a block has the focus after a click, but nobody types in it.
const NOT_TEXT = /^(range|checkbox|radio|button|submit|color|file)$/;
export const isTyping = (target) => {
  const tag = target?.tagName || "";
  return Boolean(target?.isContentEditable) || FIELDS.test(tag) || (tag === "INPUT" && !NOT_TEXT.test(target.type || "text"));
};
// The block under the pointer, whatever it draws. A block behind a zoomed one cannot be pointed at.
export const pointedBlock = (root = document) => {
  const tile = [...root.querySelectorAll(".board .tile:hover")].filter((element) => !element.hasAttribute("inert")).pop();
  return tile?.dataset.cell || null;
};
