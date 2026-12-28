// DuckDB reads CSV only as UTF-8. Bank and Excel exports are often Windows-1250 (Polish, Czech) or
// Windows-1252 (Western). Bun has no 1250 decoder, so its upper half is here.
const CP1250 =
  "€\ufffd‚\ufffd„…†‡\ufffd‰Š‹ŚŤŽŹ\ufffd‘’“”•–—\ufffd™š›śťžź\u00a0ˇ˘Ł¤Ą¦§¨©Ş«¬\u00ad®Ż°±˛ł´µ¶·¸ąş»Ľ˝ľż" +
  "ŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙";
const decode1250 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += byte < 0x80 ? String.fromCharCode(byte) : CP1250[byte - 0x80];
  return text;
};
const central = /[ąćęłńśźżčďěňřšťůžĄĆĘŁŃŚŹŻČĎĚŇŘŠŤŮŽ]/g;
const western = /[àâæçèéêëîïôœùûüÿäößñáíóúãõÀÂÆÇÈÉÊËÎÏÔŒÙÛÜŸÄÖÑÁÍÓÚÃÕ]/g;

// The text of bytes that are not UTF-8.
export const decodeOld = (bytes: Uint8Array) => {
  const cp1250 = decode1250(bytes);
  const cp1252 = new TextDecoder("windows-1252").decode(bytes);
  return (cp1250.match(central)?.length ?? 0) >= (cp1252.match(western)?.length ?? 0) ? cp1250 : cp1252;
};
