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

    // Take over the mouse while our layer is up: the page gets none of it.
    const MOUSE_EVENTS = [
      "pointerdown", "pointermove", "pointerup", "pointercancel", "pointerover", "pointerout",
      "mousedown", "mousemove", "mouseup", "mouseover", "mouseout",
      "click", "dblclick", "auxclick", "contextmenu", "dragstart", "selectstart",
    ];
    function grabMouse(handler) {
      for (const type of MOUSE_EVENTS) {
        listen(window, type, (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (e.isTrusted) handler(e);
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

      const layer = host;
      let done = false;
      grabMouse((e) => {
        if (done) return;
        if (e.type === "pointerdown" && e.button === 0) {
          host.setPointerCapture(e.pointerId);
          start = { x: e.clientX, y: e.clientY };
          shade.style.background = "transparent";
        } else if (e.type === "pointermove" && start) {
          const r = rectTo(e);
          Object.assign(box.style, {
            display: "block", left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px",
          });
        } else if (e.type === "pointerup" && start) {
          const r = rectTo(e);
          start = null;
          if (r.w < 10 || r.h < 10) {
            box.style.display = "none";
            shade.style.background = "rgba(0,0,0,.35)";
            return;
          }
          done = true;
          // The release still has a click to deliver. Keep this layer up until it has
          // passed, or it would land on the page underneath.
          setTimeout(() => {
            if (host !== layer) return; // cancelled in the meantime
            close();
            view(r);
          }, 0);
        }
      });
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

    // Where the video's picture is drawn, and which part of it actually shows
    // (sites like YouTube clip the video element inside a player box).
    function videoRects(video) {
      const b = video.getBoundingClientRect();
      const box = { x: b.x, y: b.y, w: b.width, h: b.height };
      const fit = getComputedStyle(video).objectFit;
      let picture = box;
      if (fit !== "fill" && video.videoWidth) {
        const scales = [b.width / video.videoWidth, b.height / video.videoHeight];
        const s = fit === "cover" ? Math.max(...scales) : Math.min(...scales);
        const w = video.videoWidth * s;
        const h = video.videoHeight * s;
        picture = { x: b.x + (b.width - w) / 2, y: b.y + (b.height - h) / 2, w, h };
      }
      let visible = intersect(picture, box);
      for (let n = video.parentElement; n && n !== document.body && n !== root && visible; n = n.parentElement) {
        const css = getComputedStyle(n);
        if (css.overflowX === "visible" && css.overflowY === "visible") continue;
        const c = n.getBoundingClientRect();
        if (c.width && c.height) visible = intersect(visible, { x: c.x, y: c.y, w: c.width, h: c.height });
      }
      return visible && { picture, visible };
    }

    // The video that makes up most of the selection, if there is one.
    function videoIn(r) {
      let best = null;
      let most = 0.5 * r.w * r.h;
      for (const video of document.querySelectorAll("video")) {
        // Copy-protected videos can't be redrawn, so they are zoomed like a page.
        if (!video.videoWidth || video.mediaKeys) continue;
        if (!video.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const rects = videoRects(video);
        if (rects && overlap(rects.visible, r) >= most) {
          most = overlap(rects.visible, r);
          best = { video, ...rects };
        }
      }
      return best;
    }

    // ---- Step 2: show the selection full screen ----
    // While viewing, drag moves the view, the wheel zooms and a double-click exits.
    // Nothing on the page is clickable.
    function view(r) {
      mode = "viewing";
      const found = videoIn(r);
      if (found) viewVideo(r, found);
      else viewPage(r);
    }

    const between = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

    // What both kinds of view share: mouse, wheel, keys and the full-screen window.
    function viewer(shadow, { layout, pan, zoomAt, restore }) {
      host.style.setProperty("cursor", "grab", "important");
      host.style.setProperty("touch-action", "none", "important");
      const exitBtn = el(shadow, {
        position: "absolute", top: "12px", right: "12px", width: "36px", height: "36px",
        borderRadius: "18px", background: "rgba(30,30,30,.85)", color: "#fff",
        font: "18px/36px system-ui, sans-serif", textAlign: "center",
        opacity: "0", transition: "opacity .25s",
      }, "\u2715");

      let previousState = null;
      let exited = false;
      function exit() {
        if (exited) return;
        exited = true;
        close();
        restore();
        if (previousState) browser.runtime.sendMessage({ type: "exit", state: previousState });
      }
      api.exit = exit;

      let frame = 0;
      const refit = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => mode === "viewing" && layout());
      };
      listen(window, "resize", refit);
      // Layout can keep settling for a moment after the window changes size.
      const timers = [150, 500, 1000].map((ms) => setTimeout(refit, ms));
      cleanup.push(() => { timers.forEach(clearTimeout); cancelAnimationFrame(frame); });

      // ---- Mouse: drag to move; every click is swallowed before the page sees it ----
      const onExitBtn = (e) => {
        const b = exitBtn.getBoundingClientRect();
        return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
      };
      let drag = null;
      let stillPresses = 0; // presses in a row without dragging
      let hide = 0;
      let pending = { x: 0, y: 0 };
      let panFrame = 0;
      const flush = () => {
        panFrame = 0;
        const { x, y } = pending;
        pending = { x: 0, y: 0 };
        if (x || y) pan(x, y);
      };
      cleanup.push(() => { clearTimeout(hide); cancelAnimationFrame(panFrame); });

      grabMouse((e) => {
        if (e.type === "pointerdown" && e.button === 0 && !onExitBtn(e)) {
          drag = { x: e.clientX, y: e.clientY, moved: false };
          host.setPointerCapture(e.pointerId);
          host.style.setProperty("cursor", "grabbing", "important");
        } else if (e.type === "pointermove") {
          exitBtn.style.opacity = "1";
          clearTimeout(hide);
          hide = setTimeout(() => (exitBtn.style.opacity = "0"), 1500);
          if (!drag) {
            host.style.setProperty("cursor", onExitBtn(e) ? "pointer" : "grab", "important");
            return;
          }
          const dx = e.clientX - drag.x;
          const dy = e.clientY - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) < 4) return;
          drag = { x: e.clientX, y: e.clientY, moved: true };
          pending.x += dx;
          pending.y += dy;
          if (!panFrame) panFrame = requestAnimationFrame(flush);
        } else if (e.type === "pointerup" || e.type === "pointercancel") {
          if (drag) stillPresses = drag.moved ? 0 : stillPresses + 1;
          drag = null;
          host.style.setProperty("cursor", "grab", "important");
        } else if (e.type === "click" && e.button === 0 && onExitBtn(e)) {
          exit();
        } else if (e.type === "dblclick" && e.button === 0 && stillPresses >= 2) {
          // Two quick drags also count as a double-click to the browser, so ignore those.
          exit();
        }
      });

      // ---- Scroll wheel: zoom in or out around the pointer ----
      let zoomStep = 0.15; // per wheel notch, changed in the toolbar popup
      browser.storage.local.get({ zoomStep: 15 }).then((v) => (zoomStep = v.zoomStep / 100));
      let wheel = null;
      let zoomFrame = 0;
      function onWheel(e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // Read deltaMode first: Firefox then reports mouse wheels in lines (3 per notch).
        const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
        const notches = between(e.deltaY / unit, -1, 1);
        if (!notches) return;
        wheel = { x: e.clientX, y: e.clientY, notches: (wheel ? wheel.notches : 0) + notches };
        if (zoomFrame) return;
        zoomFrame = requestAnimationFrame(() => {
          zoomFrame = 0;
          const w = wheel;
          wheel = null;
          zoomAt(w.x, w.y, Math.pow(1 + zoomStep, -w.notches));
        });
      }
      cleanup.push(() => cancelAnimationFrame(zoomFrame));
      listen(window, "wheel", onWheel, { capture: true, passive: false });

      // Leaving the page must not leave the window stuck in full screen.
      listen(window, "pagehide", exit);
      onEscape(exit);
      layout();

      browser.runtime.sendMessage({ type: "enter" }).then((state) => {
        // If Escape was pressed before the window finished switching, undo it.
        if (exited) return browser.runtime.sendMessage({ type: "exit", state });
        previousState = state;
      });
    }

    // ---- Videos: redraw the video's own picture. The page is left completely alone ----
    function viewVideo(r, { video, picture, visible }) {
      const local = (a) => ({ x: a.x - picture.x, y: a.y - picture.y, w: a.w, h: a.h });
      let size = { w: picture.w, h: picture.h }; // units for the rectangles below
      let aspect = video.videoWidth / video.videoHeight;
      let bounds = local(visible);                  // as much as the page shows
      let part = local(intersect(r, visible));      // what was selected
      const cam = { k: 1, u: 0.5, v: 0.5 };         // zoom (1 = whole video) and centre
      let dragged = false;
      let src = part;                               // what is on screen now
      let zoom = 1;

      const shadow = makeLayer();
      const canvas = document.createElement("canvas");
      Object.assign(canvas.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%", background: "#000",
      });
      shadow.appendChild(canvas);
      const ctx = canvas.getContext("2d");

      const fitZoom = () => Math.min(window.innerWidth / bounds.w, window.innerHeight / bounds.h);
      const offset = () => ({
        left: (window.innerWidth - src.w * zoom) / 2,
        top: (window.innerHeight - src.h * zoom) / 2,
      });

      function draw() {
        const dpr = window.devicePixelRatio;
        const width = Math.round(window.innerWidth * dpr);
        const height = Math.round(window.innerHeight * dpr);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        if (video.readyState < 2) return; // between videos: keep the last frame
        const ax = video.videoWidth / size.w;
        const ay = video.videoHeight / size.h;
        const { left, top } = offset();
        ctx.clearRect(0, 0, width, height);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(video, src.x * ax, src.y * ay, src.w * ax, src.h * ay,
          left * dpr, top * dpr, src.w * zoom * dpr, src.h * zoom * dpr);
      }

      function layout() {
        // A different video can start in the same player; show all of it.
        if (video.videoWidth && Math.abs(video.videoWidth / video.videoHeight - aspect) > 0.01) {
          aspect = video.videoWidth / video.videoHeight;
          size = { w: video.videoWidth, h: video.videoHeight };
          bounds = { x: 0, y: 0, ...size };
          part = bounds;
          dragged = false;
          Object.assign(cam, { k: 1, u: 0.5, v: 0.5 });
        }
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (dragged) {
          zoom = fitZoom() * cam.k;
          const w = Math.min(bounds.w, vw / zoom);
          const h = Math.min(bounds.h, vh / zoom);
          cam.u = between(cam.u, w / bounds.w / 2, 1 - w / bounds.w / 2);
          cam.v = between(cam.v, h / bounds.h / 2, 1 - h / bounds.h / 2);
          src = { x: bounds.x + cam.u * bounds.w - w / 2, y: bounds.y + cam.v * bounds.h - h / 2, w, h };
        } else {
          src = part;
          zoom = Math.min(vw / src.w, vh / src.h);
        }
        draw();
      }

      // Drop the black bars: fill the screen at the same zoom.
      function expand() {
        cam.k = Math.max(1, zoom / fitZoom());
        cam.u = (src.x + src.w / 2 - bounds.x) / bounds.w;
        cam.v = (src.y + src.h / 2 - bounds.y) / bounds.h;
        dragged = true;
        layout();
      }

      function pan(screenX, screenY) {
        if (!dragged) expand();
        cam.u -= screenX / (zoom * bounds.w);
        cam.v -= screenY / (zoom * bounds.h);
        layout();
      }

      function zoomAt(x, y, factor) {
        if (!dragged) expand();
        const k = between(cam.k * factor, 1, 20);
        if (k === cam.k) return;
        // The spot under the pointer stays under the pointer.
        const { left, top } = offset();
        const u = (src.x + (x - left) / zoom - bounds.x) / bounds.w;
        const v = (src.y + (y - top) / zoom - bounds.y) / bounds.h;
        cam.k = k;
        zoom = fitZoom() * k;
        cam.u = u - (x - window.innerWidth / 2) / (zoom * bounds.w);
        cam.v = v - (y - window.innerHeight / 2) / (zoom * bounds.h);
        layout();
      }

      let loop = 0;
      const tick = () => {
        layout();
        loop = requestAnimationFrame(tick);
      };
      viewer(shadow, { layout, pan, zoomAt, restore: () => cancelAnimationFrame(loop) });
      loop = requestAnimationFrame(tick);
    }

    // Zooming restyles the page, which would make pinned ("fixed") headers, sidebars
    // and pop-ups jump around. This holds each of them where it was.
    function pinFixed() {
      const PROPS = ["translate", "transition", "box-sizing", "width", "height",
        "min-width", "min-height", "max-width", "max-height"];
      const length = (v, size) => !v ? 0 : v.endsWith("%") ? (parseFloat(v) / 100) * size : parseFloat(v) || 0;
      const pins = [];
      for (const node of document.querySelectorAll("*")) {
        if (node === host || !node.style) continue;
        const css = getComputedStyle(node);
        if (css.position !== "fixed") continue;
        const [x, y] = css.translate === "none" ? [] : css.translate.split(" ");
        pins.push({
          node,
          dx: length(x, node.offsetWidth),
          dy: length(y, node.offsetHeight),
          saved: PROPS.map((p) => [p, node.style.getPropertyValue(p), node.style.getPropertyPriority(p)]),
        });
      }
      const set = (node, prop, value) => node.style.setProperty(prop, value, "important");

      function settle(pin, was) {
        if (!was.width && !was.height) return; // hidden
        let now = pin.node.getBoundingClientRect();
        if (Math.abs(now.width - was.width) > 0.5 || Math.abs(now.height - was.height) > 0.5) {
          set(pin.node, "box-sizing", "border-box");
          for (const side of ["width", "height"]) {
            set(pin.node, side, pin.node[side === "width" ? "offsetWidth" : "offsetHeight"] * was[side] / now[side] + "px");
            set(pin.node, "min-" + side, "0px");
            set(pin.node, "max-" + side, "none");
          }
          now = pin.node.getBoundingClientRect();
        }
        if (Math.abs(was.x - now.x) > 0.25 || Math.abs(was.y - now.y) > 0.25) {
          pin.dx += was.x - now.x;
          pin.dy += was.y - now.y;
          set(pin.node, "transition", "none");
          set(pin.node, "translate", `${pin.dx}px ${pin.dy}px`);
        }
      }

      return {
        // Run `change` (which disturbs the layout), then put everything back.
        keep(change) {
          const was = pins.map((pin) => pin.node.getBoundingClientRect());
          change();
          pins.forEach((pin, i) => settle(pin, was[i]));
        },
        release() {
          for (const pin of pins) {
            for (const [prop, value, priority] of pin.saved) pin.node.style.setProperty(prop, value, priority);
          }
        },
      };
    }

    // ---- Everything else: zoom the live page so the selection fills the screen ----
    function viewPage(r) {
      const anchor = anchorFor(r);
      const savedStyle = root.getAttribute("style");
      const start = { x: window.scrollX, y: window.scrollY, href: location.href };
      const scrolled = new Map(); // inner scroll areas we moved, with their old positions
      // Some pages lock their own scrolling (for example behind a pop-up viewer).
      const locked = [root, document.body].some((n) => n && getComputedStyle(n).overflowY === "hidden");
      const width = root.getBoundingClientRect().width;
      const pins = pinFixed();

      let rect = r;          // the part of the unzoomed window that is on screen
      let zoom = 1;
      let shift = { x: 0, y: 0 };
      let dragged = false;   // after the first drag the black bars go away

      const shadow = makeLayer();
      const bars = [0, 1, 2, 3].map(() => el(shadow, { position: "absolute", background: "#000" }));

      const set = (prop, value) => root.style.setProperty(prop, value, "important");
      const move = () => set("transform", `translate(${shift.x}px, ${shift.y}px) scale(${zoom})`);
      const elementAt = (x, y) => document.elementsFromPoint(x, y).find((n) => n !== host) || root;

      // The page at normal size, ready to be measured. The empty transform stays on
      // so that pinned elements don't switch back and forth.
      function unzoom() {
        set("transition", "none");
        set("transform-origin", "0 0");
        set("overflow", "hidden");
        set("box-sizing", "border-box");
        set("width", width + "px"); // no re-wrapping when the scrollbar goes away
        set("transform", "translate(0px, 0px)");
      }

      // Put `rect` (measured on the unzoomed page) in the middle of the screen.
      // Must be called right after unzoom().
      function place() {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (dragged) {
          const w = vw / zoom;
          const h = vh / zoom;
          rect = { x: between(rect.x, 0, vw - w), y: between(rect.y, 0, vh - h), w, h };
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
        // place. Measuring copes with scrolling and with sticky elements.
        const ref = elementAt(rect.x + rect.w / 2, rect.y + rect.h / 2);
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

      function layout() {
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

      // Drop the black bars: show the page across the whole screen at the same zoom.
      function expand() {
        dragged = true;
        const w = window.innerWidth / zoom;
        const h = window.innerHeight / zoom;
        rect = { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w, h };
        layout();
      }

      // Move the view by screen pixels. It first pans across the window, and once
      // it reaches an edge it scrolls the page underneath.
      const carry = { x: 0, y: 0 };
      function pan(screenX, screenY) {
        if (!dragged) expand();
        const wantX = rect.x - screenX / zoom;
        const wantY = rect.y - screenY / zoom;
        const x = between(wantX, 0, window.innerWidth - rect.w);
        const y = between(wantY, 0, window.innerHeight - rect.h);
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
        pins.keep(() => scrollAt(elementAt(rect.x + rect.w / 2, rect.y + rect.h / 2), dx, dy));
        place();
      }

      function zoomAt(x, y, factor) {
        if (!dragged) expand();
        const next = between(zoom * factor, 1, 40);
        if (next === zoom) return;
        // The spot under the pointer stays under the pointer.
        const pageX = rect.x + x / zoom;
        const pageY = rect.y + y / zoom;
        zoom = next;
        rect = { x: pageX - x / zoom, y: pageY - y / zoom, w: window.innerWidth / zoom, h: window.innerHeight / zoom };
        layout();
      }

      function restore() {
        pins.release();
        if (savedStyle === null) root.removeAttribute("style");
        else root.setAttribute("style", savedStyle);
        scrolled.forEach((pos, node) => node.scrollTo({ ...pos, behavior: "instant" }));
        // If the page changed address meanwhile, don't jump around on the new one.
        if (location.href === start.href) window.scrollTo({ left: start.x, top: start.y, behavior: "instant" });
      }

      pins.keep(unzoom);
      viewer(shadow, { layout, pan, zoomAt, restore });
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
