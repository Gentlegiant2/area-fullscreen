"use strict";

// Injected on every hotkey press. The first run sets things up; later runs toggle.
if (!window.__areaFullscreen) {
  window.__areaFullscreen = (() => {
    const root = document.documentElement;
    let mode = "idle"; // idle | selecting | viewing
    let host = null;
    let cleanup = [];

    function listen(target, type, fn, opts) {
      target.addEventListener(type, fn, opts);
      cleanup.push(() => target.removeEventListener(type, fn, opts));
    }

    function el(parent, css, text) {
      const node = document.createElement("div");
      Object.assign(node.style, css);
      if (text) node.textContent = text;
      parent.appendChild(node);
      return node;
    }

    // A full-window layer in the browser's "top layer": it sits above everything
    // on the page and is not affected by the zoom applied to the page.
    function makeLayer() {
      host = document.createElement("div");
      host.setAttribute("popover", "manual");
      host.tabIndex = -1;
      host.style.cssText = [
        "position:fixed", "inset:0", "width:100vw", "height:100vh", "max-width:none",
        "max-height:none", "margin:0", "padding:0", "border:0", "outline:0",
        "background:transparent", "overflow:hidden",
      ].map((rule) => rule + " !important").join(";");
      const shadow = host.attachShadow({ mode: "closed" });
      root.appendChild(host);
      host.showPopover();
      host.focus({ preventScroll: true });
      return shadow;
    }

    function close() {
      cleanup.forEach((fn) => fn());
      cleanup = [];
      if (host) host.remove();
      host = null;
      mode = "idle";
    }

    function onEscape(fn) {
      for (const type of ["keydown", "keyup"]) {
        listen(window, type, (e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (type === "keydown") fn();
        }, true);
      }
    }

    // ---- Step 1: drag a rectangle ----
    function select() {
      mode = "selecting";
      const shadow = makeLayer();
      host.style.setProperty("cursor", "crosshair", "important");

      const shade = el(shadow, { position: "absolute", inset: "0", background: "rgba(0,0,0,.35)", touchAction: "none" });
      const box = el(shadow, {
        position: "absolute", display: "none", border: "2px solid #4dabf7",
        boxShadow: "0 0 0 100vmax rgba(0,0,0,.45)", pointerEvents: "none",
      });
      el(shadow, {
        position: "absolute", top: "16px", left: "50%", transform: "translateX(-50%)",
        padding: "8px 14px", borderRadius: "8px", background: "#1b1d23", color: "#fff",
        font: "14px system-ui, sans-serif", pointerEvents: "none", whiteSpace: "nowrap",
      }, "Drag to select an area  ·  Esc to cancel");

      let start = null;
      const rectTo = (e) => ({
        x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY),
        w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y),
      });

      listen(shade, "pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        shade.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY };
        shade.style.background = "transparent";
      });
      listen(shade, "pointermove", (e) => {
        if (!start) return;
        const r = rectTo(e);
        Object.assign(box.style, {
          display: "block", left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px",
        });
      });
      listen(shade, "pointerup", (e) => {
        if (!start) return;
        const r = rectTo(e);
        start = null;
        if (r.w < 10 || r.h < 10) {
          box.style.display = "none";
          shade.style.background = "rgba(0,0,0,.35)";
          return;
        }
        close();
        view(r);
      });
      // Clicks on the layer must not reach the page (which might close a viewer, etc.)
      for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup"]) {
        listen(host, type, (e) => e.stopPropagation());
      }
      listen(window, "wheel", (e) => e.preventDefault(), { capture: true, passive: false });
      onEscape(close);
    }

    // Remember the selection relative to the thing under it, so it still lines up
    // if the page reflows when the window becomes full screen.
    function anchorFor(r) {
      const stack = document.elementsFromPoint(r.x + r.w / 2, r.y + r.h / 2);
      const covered = (b) =>
        Math.max(0, Math.min(b.right, r.x + r.w) - Math.max(b.left, r.x)) *
        Math.max(0, Math.min(b.bottom, r.y + r.h) - Math.max(b.top, r.y)) / (r.w * r.h);
      let node = stack.find((n) => n.matches("video,img,canvas,iframe,svg") && covered(n.getBoundingClientRect()) > 0.6);
      if (!node) {
        node = stack[0] || document.body || root;
        while (node.parentElement && node.parentElement !== root && covered(node.getBoundingClientRect()) < 0.99) {
          node = node.parentElement;
        }
      }
      const b = node.getBoundingClientRect();
      return {
        node,
        fx: (r.x - b.left) / b.width, fy: (r.y - b.top) / b.height,
        fw: r.w / b.width, fh: r.h / b.height,
      };
    }

    const overlap = (a, b) =>
      Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
      Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

    function intersect(a, b) {
      const x = Math.max(a.x, b.x);
      const y = Math.max(a.y, b.y);
      const w = Math.min(a.x + a.w, b.x + b.w) - x;
      const h = Math.min(a.y + a.h, b.y + b.h) - y;
      return w >= 1 && h >= 1 ? { x, y, w, h } : null;
    }

    // Where the video's picture actually shows: without letterboxing, and cut to
    // the player box around it (sites like YouTube clip the video element).
    function pictureOf(video) {
      const b = video.getBoundingClientRect();
      let pic = { x: b.x, y: b.y, w: b.width, h: b.height };
      const fit = getComputedStyle(video).objectFit;
      if ((fit === "contain" || fit === "scale-down") && video.videoWidth) {
        const s = Math.min(b.width / video.videoWidth, b.height / video.videoHeight);
        const w = video.videoWidth * s;
        const h = video.videoHeight * s;
        pic = { x: b.x + (b.width - w) / 2, y: b.y + (b.height - h) / 2, w, h };
      }
      for (let n = video.parentElement; n && n !== document.body && n !== root && pic; n = n.parentElement) {
        const css = getComputedStyle(n);
        if (css.overflowX === "visible" && css.overflowY === "visible") continue;
        const c = n.getBoundingClientRect();
        if (c.width && c.height) pic = intersect(pic, { x: c.x, y: c.y, w: c.width, h: c.height });
      }
      return pic && pic.w >= 1 && pic.h >= 1 ? pic : null;
    }

    // The video that makes up most of the selection, if there is one.
    function videoIn(r) {
      let best = null;
      let most = 0.5 * r.w * r.h;
      for (const video of document.querySelectorAll("video")) {
        if (!video.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const picture = pictureOf(video);
        if (picture && overlap(picture, r) >= most) {
          most = overlap(picture, r);
          best = { video, picture };
        }
      }
      return best;
    }

    // ---- Step 2: zoom the live page so the selection fills the screen ----
    // While viewing, a plain click goes to the page, a drag moves the view, the
    // wheel zooms and a double-click exits.
    function view(r) {
      mode = "viewing";
      const anchor = anchorFor(r);
      // On a video the view stays inside the picture and never scrolls the page.
      const found = videoIn(r);
      const video = found && found.video;
      let bounds = found && found.picture;
      let part = null;       // the selected part of the picture, as fractions of it
      if (found) {
        const p = intersect(r, bounds);
        part = { u: (p.x - bounds.x) / bounds.w, v: (p.y - bounds.y) / bounds.h, w: p.w / bounds.w, h: p.h / bounds.h };
      }
      const cam = { k: 1, u: 0.5, v: 0.5 }; // zoom (1 = whole video) and the centre shown
      const savedStyle = root.getAttribute("style");
      const start = { x: window.scrollX, y: window.scrollY, href: location.href };
      const scrolled = new Map(); // inner scroll areas we moved, with their old positions
      // Some pages lock their own scrolling (for example behind a pop-up viewer).
      const locked = [root, document.body].some((n) => n && getComputedStyle(n).overflowY === "hidden");

      let rect = r;          // the part of the unzoomed window that is on screen
      let zoom = 1;
      let shift = { x: 0, y: 0 };
      let dragged = false;   // after the first drag the black bars go away

      const shadow = makeLayer();
      // The layer lets clicks through; only the black bars and the close button catch them.
      host.style.setProperty("pointer-events", "none", "important");

      const bars = [0, 1, 2, 3].map(() => el(shadow, { position: "absolute", background: "#000", pointerEvents: "auto" }));
      const exitBtn = el(shadow, {
        position: "absolute", top: "12px", right: "12px", width: "36px", height: "36px",
        borderRadius: "18px", background: "rgba(30,30,30,.85)", color: "#fff",
        font: "18px/36px system-ui, sans-serif", textAlign: "center", pointerEvents: "auto", cursor: "pointer",
        opacity: "0", transition: "opacity .25s",
      }, "✕");

      const set = (prop, value) => root.style.setProperty(prop, value, "important");
      const move = () => set("transform", `translate(${shift.x}px, ${shift.y}px) scale(${zoom})`);
      const clamp = (v, max) => Math.max(0, Math.min(v, max));
      const elementAt = (x, y) => document.elementsFromPoint(x, y).find((n) => n !== host) || root;

      const between = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
      const fitZoom = () => Math.min(window.innerWidth / bounds.w, window.innerHeight / bounds.h);

      function videoRect() {
        const w = Math.min(bounds.w, window.innerWidth / zoom);
        const h = Math.min(bounds.h, window.innerHeight / zoom);
        cam.u = between(cam.u, w / bounds.w / 2, 1 - w / bounds.w / 2);
        cam.v = between(cam.v, h / bounds.h / 2, 1 - h / bounds.h / 2);
        return { x: bounds.x + cam.u * bounds.w - w / 2, y: bounds.y + cam.v * bounds.h - h / 2, w, h };
      }

      function unzoom() {
        set("transition", "none");
        set("transform-origin", "0 0");
        set("overflow", "hidden");
        set("transform", "none");
      }

      // Put `rect` (measured on the unzoomed page) in the middle of the screen.
      // Must be called right after unzoom().
      function place() {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const picture = video && video.isConnected ? pictureOf(video) : null;
        if (video) {
          if (picture) bounds = picture;
          if (dragged) {
            zoom = fitZoom() * cam.k;
            rect = videoRect();
          } else {
            rect = {
              x: bounds.x + part.u * bounds.w, y: bounds.y + part.v * bounds.h,
              w: part.w * bounds.w, h: part.h * bounds.h,
            };
            zoom = Math.min(vw / rect.w, vh / rect.h);
          }
        } else if (dragged) {
          const w = vw / zoom;
          const h = vh / zoom;
          rect = { x: clamp(rect.x, vw - w), y: clamp(rect.y, vh - h), w, h };
        } else {
          if (anchor.node.isConnected) {
            const b = anchor.node.getBoundingClientRect();
            rect = {
              x: b.left + anchor.fx * b.width, y: b.top + anchor.fy * b.height,
              w: anchor.fw * b.width, h: anchor.fh * b.height,
            };
          }
          zoom = Math.min(vw / rect.w, vh / rect.h);
        }
        const w = rect.w * zoom;
        const h = rect.h * zoom;
        const left = (vw - w) / 2;
        const top = (vh - h) / 2;

        // Scale first, measure where a reference element landed, then move it into
        // place. Measuring copes with scrolling and with fixed or sticky elements.
        const ref = picture ? video : elementAt(rect.x + rect.w / 2, rect.y + rect.h / 2);
        const before = ref.getBoundingClientRect();
        set("transform", `scale(${zoom})`);
        const after = ref.getBoundingClientRect();
        shift = {
          x: left - (after.left + (rect.x - before.left) * zoom),
          y: top - (after.top + (rect.y - before.top) * zoom),
        };
        move();

        const bar = (node, x, y, bw, bh) => Object.assign(node.style, {
          left: x + "px", top: y + "px", width: Math.max(0, bw) + "px", height: Math.max(0, bh) + "px",
        });
        bar(bars[0], 0, 0, vw, top);
        bar(bars[1], 0, top + h, vw, vh - top - h);
        bar(bars[2], 0, top, left, h);
        bar(bars[3], left + w, top, vw - left - w, h);
      }

      function fit() {
        if (mode !== "viewing") return;
        unzoom();
        place();
      }

      // Scroll whatever scrolls at this spot: inner scroll areas first, then the page.
      function scrollAt(node, dx, dy) {
        let fixed = false;
        for (let n = node; n && n !== root && n !== document.body; n = n.parentElement) {
          const css = getComputedStyle(n);
          if (css.position === "fixed") fixed = true;
          const canX = /auto|scroll/.test(css.overflowX) && n.scrollWidth > n.clientWidth;
          const canY = /auto|scroll/.test(css.overflowY) && n.scrollHeight > n.clientHeight;
          if (!(canX && dx) && !(canY && dy)) continue;
          const x = n.scrollLeft;
          const y = n.scrollTop;
          n.scrollBy({ left: canX ? dx : 0, top: canY ? dy : 0, behavior: "instant" });
          if (!scrolled.has(n)) scrolled.set(n, { left: x, top: y });
          dx -= n.scrollLeft - x;
          dy -= n.scrollTop - y;
          if (Math.abs(dx) < 1) dx = 0;
          if (Math.abs(dy) < 1) dy = 0;
        }
        if (!fixed && !locked && (dx || dy)) window.scrollBy({ left: dx, top: dy, behavior: "instant" });
      }

      // Move the view by screen pixels. It first pans across the window, and once
      // it reaches an edge it scrolls the page underneath.
      const carry = { x: 0, y: 0 };
      function pan(screenX, screenY) {
        if (!dragged) expand();
        if (video) {
          cam.u -= screenX / (zoom * bounds.w);
          cam.v -= screenY / (zoom * bounds.h);
          const next = videoRect();
          shift.x -= (next.x - rect.x) * zoom;
          shift.y -= (next.y - rect.y) * zoom;
          rect = next;
          return move();
        }
        const wantX = rect.x - screenX / zoom;
        const wantY = rect.y - screenY / zoom;
        const x = clamp(wantX, window.innerWidth - rect.w);
        const y = clamp(wantY, window.innerHeight - rect.h);
        shift.x -= (x - rect.x) * zoom;
        shift.y -= (y - rect.y) * zoom;
        rect.x = x;
        rect.y = y;

        carry.x += wantX - x;
        carry.y += wantY - y;
        const dx = Math.trunc(carry.x);
        const dy = Math.trunc(carry.y);
        carry.x -= dx;
        carry.y -= dy;
        if (!dx && !dy) return move();
        unzoom();
        scrollAt(elementAt(rect.x + rect.w / 2, rect.y + rect.h / 2), dx, dy);
        place();
      }

      // Drop the black bars: show the page across the whole screen at the same zoom.
      function expand() {
        dragged = true;
        if (video) {
          cam.k = Math.max(1, zoom / fitZoom());
          cam.u = (rect.x + rect.w / 2 - bounds.x) / bounds.w;
          cam.v = (rect.y + rect.h / 2 - bounds.y) / bounds.h;
          return fit();
        }
        const w = window.innerWidth / zoom;
        const h = window.innerHeight / zoom;
        rect = { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w, h };
        fit();
      }

      // ---- Scroll wheel: zoom in or out around the pointer ----
      let zoomStep = 0.15; // per wheel notch, changed in the toolbar popup
      browser.storage.local.get({ zoomStep: 15 }).then((v) => (zoomStep = v.zoomStep / 100));

      function zoomAt(x, y, notches) {
        if (!dragged) expand();
        if (video) {
          const k = between(cam.k * Math.pow(1 + zoomStep, -notches), 1, 20);
          if (k === cam.k) return;
          // The spot under the pointer stays under the pointer.
          const left = (window.innerWidth - rect.w * zoom) / 2;
          const top = (window.innerHeight - rect.h * zoom) / 2;
          const u = (rect.x + (x - left) / zoom - bounds.x) / bounds.w;
          const v = (rect.y + (y - top) / zoom - bounds.y) / bounds.h;
          cam.k = k;
          zoom = fitZoom() * k;
          cam.u = u - (x - window.innerWidth / 2) / (zoom * bounds.w);
          cam.v = v - (y - window.innerHeight / 2) / (zoom * bounds.h);
          return fit();
        }
        const next = Math.max(1, Math.min(40, zoom * Math.pow(1 + zoomStep, -notches)));
        if (next === zoom) return;
        // The spot under the pointer stays under the pointer.
        const pageX = rect.x + x / zoom;
        const pageY = rect.y + y / zoom;
        zoom = next;
        rect = { x: pageX - x / zoom, y: pageY - y / zoom, w: window.innerWidth / zoom, h: window.innerHeight / zoom };
        fit();
      }

      let wheel = null;
      let zoomFrame = 0;
      function onWheel(e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // Read deltaMode first: Firefox then reports mouse wheels in lines (3 per notch).
        const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
        const notches = Math.max(-1, Math.min(1, e.deltaY / unit));
        if (!notches) return;
        wheel = { x: e.clientX, y: e.clientY, notches: (wheel ? wheel.notches : 0) + notches };
        if (zoomFrame) return;
        zoomFrame = requestAnimationFrame(() => {
          zoomFrame = 0;
          const w = wheel;
          wheel = null;
          zoomAt(w.x, w.y, w.notches);
        });
      }
      cleanup.push(() => cancelAnimationFrame(zoomFrame));

      let previousState = null;
      let exited = false;
      function exit() {
        if (exited) return;
        exited = true;
        close();
        if (savedStyle === null) root.removeAttribute("style");
        else root.setAttribute("style", savedStyle);
        scrolled.forEach((pos, node) => node.scrollTo({ ...pos, behavior: "instant" }));
        // If a click took you to another page, don't jump around on the new one.
        if (location.href === start.href) window.scrollTo({ left: start.x, top: start.y, behavior: "instant" });
        if (previousState) browser.runtime.sendMessage({ type: "exit", state: previousState });
      }
      api.exit = exit;

      let frame = 0;
      const refit = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fit);
      };
      listen(window, "resize", refit);
      if (video) {
        const sizes = new ResizeObserver(refit);
        const styles = new MutationObserver(refit);
        sizes.observe(video);
        styles.observe(video, { attributes: true, attributeFilter: ["style", "class"] });
        listen(video, "resize", refit); // a new video with a different shape
        cleanup.push(() => { sizes.disconnect(); styles.disconnect(); });
      }
      // Layout can keep settling for a moment after the window changes size.
      const timers = [150, 500, 1000].map((ms) => setTimeout(refit, ms));
      cleanup.push(() => { timers.forEach(clearTimeout); cancelAnimationFrame(frame); });

      // ---- Mouse: a press that moves is a drag; one that stays put is a normal click ----
      const onExitBtn = (e) => {
        const b = exitBtn.getBoundingClientRect();
        return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
      };
      let press = null;
      let wasDrag = false; // the last press moved, so swallow the click that follows
      let stillPresses = 0; // presses in a row without dragging
      let hide = 0;
      let pending = { x: 0, y: 0 };
      let panFrame = 0;
      const afterClick = [];
      const flush = () => {
        panFrame = 0;
        const { x, y } = pending;
        pending = { x: 0, y: 0 };
        if (x || y) pan(x, y);
      };
      cleanup.push(() => {
        clearTimeout(hide);
        afterClick.forEach(clearTimeout);
        cancelAnimationFrame(panFrame);
      });

      function block(e) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }

      function endPress() {
        if (!press) return;
        wasDrag = press.moved;
        stillPresses = press.moved ? 0 : stillPresses + 1;
        press = null;
        host.style.setProperty("pointer-events", "none", "important");
        host.style.removeProperty("cursor");
      }

      function onPointer(e) {
        if (!e.isTrusted) return;
        const onLayer = e.target === host; // a black bar or the close button

        switch (e.type) {
          case "pointerdown":
            wasDrag = false;
            if (e.button === 0 && !onExitBtn(e)) press = { x: e.clientX, y: e.clientY, moved: false };
            if (onLayer) block(e);
            break;
          case "pointermove": {
            exitBtn.style.opacity = "1";
            clearTimeout(hide);
            hide = setTimeout(() => (exitBtn.style.opacity = "0"), 1500);
            if (!press) return;
            if (!(e.buttons & 1)) return endPress();
            const dx = e.clientX - press.x;
            const dy = e.clientY - press.y;
            if (!press.moved && Math.hypot(dx, dy) < 4) return;
            if (!press.moved) {
              // It is a drag: from here on the page no longer sees the mouse.
              host.style.setProperty("pointer-events", "auto", "important");
              host.style.setProperty("cursor", "grabbing", "important");
            }
            press = { x: e.clientX, y: e.clientY, moved: true };
            pending.x += dx;
            pending.y += dy;
            if (!panFrame) panFrame = requestAnimationFrame(flush);
            block(e);
            break;
          }
          case "pointerup":
          case "pointercancel":
            if ((press && press.moved) || onLayer) block(e);
            endPress();
            break;
          case "mousedown":
            if (onLayer) block(e);
            break;
          case "mousemove":
            if (press && press.moved) block(e);
            break;
          case "mouseup":
            if (wasDrag || onLayer) block(e);
            break;
          case "click":
            if (e.button === 0 && onExitBtn(e)) {
              block(e);
              exit();
            } else if (onLayer || (wasDrag && e.detail)) {
              block(e);
            } else {
              const link = e.target.closest && e.target.closest("a[href]");
              // A link that opens a new tab would leave this one stuck in full screen.
              if (link && (link.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey)) exit();
              // The click may have changed the page (a viewer opening, say): line up again.
              else afterClick.push(setTimeout(refit, 100), setTimeout(refit, 600));
            }
            break;
          case "dblclick":
            block(e);
            // Two quick drags also count as a double-click to the browser, so ignore those.
            if (e.button === 0 && stillPresses >= 2) exit();
            break;
          case "dragstart":
          case "selectstart":
            if (press) e.preventDefault(); // no text selection or ghost images while dragging
            break;
          default: // right and middle clicks
            if (onLayer) block(e);
        }
      }
      for (const type of [
        "pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove",
        "mouseup", "click", "dblclick", "auxclick", "contextmenu", "dragstart", "selectstart",
      ]) {
        listen(window, type, onPointer, true);
      }
      // Following a link must not leave the window stuck in full screen.
      listen(window, "pagehide", exit);
      listen(window, "wheel", onWheel, { capture: true, passive: false });
      onEscape(exit);
      fit();

      browser.runtime.sendMessage({ type: "enter" }).then((state) => {
        // If Escape was pressed before the window finished switching, undo it.
        if (exited) return browser.runtime.sendMessage({ type: "exit", state });
        previousState = state;
      });
    }

    const api = {
      exit: null,
      toggle() {
        if (mode === "idle") select();
        else if (mode === "selecting") close();
        else api.exit();
      },
    };
    return api;
  })();
}

window.__areaFullscreen.toggle();
