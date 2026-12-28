// Changes that reach the server from outside this page (the morph command line, another tab) arrive
// here as events. The stream is read with fetch, so it carries the token header; it reconnects by itself.
import "/assets/token.js";

export const listen = (handlers) => {
  let wait = 500;
  const connect = async () => {
    try {
      const response = await fetch("/api/events");
      if (!response.ok || !response.body) throw new Error(`events ${response.status}`);
      wait = 500;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let index;
        while ((index = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const data = block.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("");
          if (!data) continue;
          let event = null;
          try { event = JSON.parse(data); } catch { continue; }
          handlers[event?.type]?.(event);
        }
      }
    } catch { /* the server is away; try again */ }
    setTimeout(connect, wait);
    wait = Math.min(wait * 2, 10000);
  };
  connect();
};
