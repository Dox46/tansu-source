// Tansu website: media placeholders, video playback, download links.
// No cookies, no storage, no analytics. The only request to another host is
// the GitHub API call below, which reads the latest release's file list (names,
// sizes and SHA-256 checksums).
(() => {
  "use strict";

  const RELEASES = "https://github.com/Dox46/tansu/releases/latest";
  const API = "https://api.github.com/repos/Dox46/tansu/releases/latest";
  const lang = document.documentElement.lang || "en";
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  /* ---------- Media: placeholders until the files exist ---------- */

  const missing = (figure) => figure.classList.add("is-missing");

  document.querySelectorAll(".media img").forEach((img) => {
    const figure = img.closest(".media");
    if (img.complete && img.naturalWidth === 0) missing(figure);
    img.addEventListener("error", () => missing(figure));
  });

  const videos = [...document.querySelectorAll(".media video")];
  const visible = new Set();

  const play = (video) => {
    if (reduceMotion.matches || video.dataset.paused === "user") return;
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  };

  const setButton = (video) => {
    const button = video.parentElement.querySelector(".playpause");
    if (!button) return;
    const playing = !video.paused;
    button.setAttribute("aria-pressed", String(!playing));
    button.setAttribute("aria-label", playing ? button.dataset.pause : button.dataset.play);
    button.innerHTML = playing
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg>';
  };

  videos.forEach((video) => {
    const figure = video.closest(".media");
    // The poster stands for the video: if it is not there yet, show the placeholder.
    const poster = video.getAttribute("poster");
    if (poster) {
      const probe = new Image();
      probe.onerror = () => missing(figure);
      probe.src = poster;
    } else {
      missing(figure);
    }
    const sources = video.querySelectorAll("source");
    const last = sources[sources.length - 1];
    if (last) last.addEventListener("error", () => { video.dataset.broken = "1"; figure.classList.add("no-video"); });

    const button = figure.querySelector(".playpause");
    if (button) {
      button.addEventListener("click", () => {
        if (video.paused) {
          delete video.dataset.paused;
          video.preload = "auto";
          const p = video.play();
          if (p && p.catch) p.catch(() => {});
        } else {
          video.dataset.paused = "user";
          video.pause();
        }
      });
      video.addEventListener("play", () => setButton(video));
      video.addEventListener("pause", () => setButton(video));
      setButton(video);
    }
  });

  if ("IntersectionObserver" in window && videos.length) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const video = e.target;
        if (e.isIntersecting) {
          visible.add(video);
          if (video.closest(".is-missing") || video.dataset.broken) continue;
          video.preload = "auto";
          play(video);
        } else {
          visible.delete(video);
          if (!video.paused) video.pause();
        }
      }
    }, { threshold: 0.35 });
    videos.forEach((v) => io.observe(v));
  }

  reduceMotion.addEventListener?.("change", () => {
    videos.forEach((v) => (reduceMotion.matches ? v.pause() : visible.has(v) && play(v)));
  });

  /* ---------- Download: detect the system, then fill exact links ---------- */

  const detectOS = () => {
    const ua = navigator.userAgent || "";
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    const p = (platform + " " + ua).toLowerCase();
    if (/android|iphone|ipad|ipod/.test(p) || (/mac/.test(p) && navigator.maxTouchPoints > 1)) return "mobile";
    if (/win/.test(p)) return "win";
    if (/mac/.test(p)) return "mac";
    if (/linux|x11|cros|bsd/.test(p)) return "linux";
    return "other";
  };
  const os = detectOS();

  // Hero buttons: label and requirements for this system.
  document.querySelectorAll("[data-dl]").forEach((el) => {
    const label = el.querySelector("[data-label]");
    const text = el.dataset[os] || el.dataset.other;
    if (label && text) label.textContent = text;
    if (os === "mobile" || os === "other") el.href = "download.html";
  });
  // No file to name on a phone or an unknown system: no version line under the button.
  if (os === "mobile" || os === "other") document.querySelectorAll("[data-dl-meta]").forEach((el) => el.remove());
  document.querySelectorAll("[data-req]").forEach((el) => {
    const text = el.dataset[os] || el.dataset.other;
    if (text) el.textContent = text;
  });
  document.querySelectorAll("[data-platform]").forEach((el) => {
    el.classList.toggle("is-current", el.dataset.platform === os);
  });
  // Put this system's column first on small screens.
  const current = document.querySelector('[data-platform].is-current');
  if (current && window.matchMedia("(max-width: 980px)").matches) current.parentElement.prepend(current);

  const mb = (bytes) => {
    const n = bytes / 1024 / 1024;
    return new Intl.NumberFormat(lang, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n) + (lang === "fr" ? " Mo" : " MB");
  };

  const pick = (assets) => {
    const by = (re) => assets.filter((a) => re.test(a.name) && !/\.blockmap$/i.test(a.name));
    const dmgs = by(/\.dmg$/i);
    const arm = dmgs.find((a) => /arm64|aarch64/i.test(a.name));
    const intel = dmgs.find((a) => /x64|x86_64|intel/i.test(a.name) || (!/arm64|aarch64|universal/i.test(a.name) && a !== arm));
    const universal = dmgs.find((a) => /universal/i.test(a.name));
    return {
      win: by(/\.exe$/i)[0],
      mac: universal || arm || dmgs[0],
      "mac-intel": universal ? undefined : (arm && intel && intel !== arm ? intel : undefined),
      linux: by(/\.appimage$/i)[0],
      deb: by(/\.deb$/i)[0],
    };
  };

  const fill = (release) => {
    if (!release || !Array.isArray(release.assets)) return;
    const found = pick(release.assets);

    document.querySelectorAll("[data-asset]").forEach((el) => {
      const asset = found[el.dataset.asset];
      if (!asset) return;
      el.href = asset.browser_download_url;
      el.hidden = false;
      const size = el.closest(".platform")?.querySelector(`[data-size="${el.dataset.asset}"]`);
      if (size) size.textContent = asset.name + " · " + mb(asset.size);
    });

    // SHA-256 of each file, from the "digest" GitHub gives every release asset.
    const sha = (asset) => {
      const m = /^sha256:([0-9a-f]{64})$/i.exec((asset && asset.digest) || "");
      return m ? m[1].toLowerCase() : "";
    };
    document.querySelectorAll("[data-hash]").forEach((box) => {
      const keys = box.dataset.hash.split(/\s+/);
      const rows = box.querySelector("[data-hash-rows]");
      const withHash = keys.map((k) => found[k]).filter((a) => sha(a));
      if (!rows || !withHash.length) return;
      rows.replaceChildren(...withHash.map((asset, i) => {
        const row = document.createElement("p");
        row.className = "hash-row";
        const label = document.createElement("span");
        label.className = "hash-label";
        // The first file is the one named above; others say which file they are.
        label.textContent = i === 0 && asset === found[keys[0]] ? "SHA-256" : "SHA-256 · " + asset.name;
        const value = document.createElement("code");
        value.className = "hash-value";
        value.textContent = sha(asset);
        row.append(label, value);
        return row;
      }));
      const cmd = box.querySelector("[data-cmd]");
      if (cmd) cmd.textContent = cmd.dataset.cmd.replace("{file}", withHash[0].name);
      box.hidden = false;
    });
    const sums = release.assets.find((a) => /^sha256sums(\.txt)?$/i.test(a.name));
    document.querySelectorAll("[data-sums]").forEach((el) => {
      if (!sums) return;
      const link = el.querySelector("a");
      if (link) link.href = sums.browser_download_url;
      el.hidden = false;
    });

    const hero = found[os];
    if (hero) document.querySelectorAll("[data-dl]").forEach((el) => (el.href = hero.browser_download_url));

    const tag = String(release.tag_name || "").replace(/^v/i, "");
    // A release can carry older files for some systems (macOS and Linux may lag
    // behind Windows): each file says its own version, read from its name.
    const verOf = (asset) => ((/(\d+\.\d+\.\d+)/.exec(asset.name) || [])[1] || tag);
    const fmt = (opts) => {
      try { return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, opts).format(new Date(release.published_at)); }
      catch (_) { return ""; }
    };
    const short = release.published_at ? fmt({ day: "numeric", month: "short", year: "numeric" }) : "";
    const long = release.published_at ? fmt({ day: "numeric", month: "long", year: "numeric" }) : "";
    const describe = (el, asset, extra) => {
      const v = verOf(asset);
      el.textContent = (v === tag ? el.dataset.template : el.dataset.templateOld)
        .replace("{v}", v).replace("{s}", mb(asset.size)).replace("{d}", extra.d || "")
        .replace(/\s*·\s*$/, "");
    };
    if (hero) document.querySelectorAll("[data-dl-meta]").forEach((el) => describe(el, hero, { d: short }));
    document.querySelectorAll("[data-ver]").forEach((el) => {
      const asset = found[el.dataset.ver];
      if (asset) describe(el, asset, { d: long });
    });
    const version = document.querySelector("[data-version]");
    if (version && tag) {
      let date = "";
      if (release.published_at) {
        try {
          date = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : lang, { year: "numeric", month: "long", day: "numeric" }).format(new Date(release.published_at));
        } catch (_) { /* keep it empty */ }
      }
      version.textContent = (version.dataset.template || "Version {v}")
        .replace("{v}", tag)
        .replace("{d}", date)
        .replace(/\s*[·,]\s*$/, "");
      if (version.dataset.linkText) {
        const all = document.createElement("a");
        all.href = "https://github.com/Dox46/tansu/releases";
        all.textContent = version.dataset.linkText;
        if (lang !== "en") all.hreflang = "en";
        version.append(" · ", all);
      }
      version.hidden = false;
    }
  };

  // Only pages with a download button ask GitHub.
  const wantsRelease = document.querySelector("[data-dl], [data-asset]");
  if (wantsRelease && window.fetch && (location.protocol !== "file:" || document.documentElement.dataset.api === "on")) {
    fetch(API, { headers: { Accept: "application/vnd.github+json" }, credentials: "omit", referrerPolicy: "no-referrer" })
      .then((r) => (r.ok ? r.json() : null))
      .then(fill)
      .catch(() => { /* no release yet, offline or rate limited: the links go to the releases page */ });
  }

  // After a click on a file: what to do next, for that system (the download itself goes on).
  const done = document.getElementById("dl-done");
  if (done) {
    const close = () => { done.hidden = true; done.classList.remove("is-open"); };
    const sys = (el) => {
      const k = el.dataset.asset || os;
      return k === "deb" ? "linux" : k === "mac-intel" ? "mac" : k;
    };
    document.addEventListener("click", (e) => {
      const el = e.target.closest("[data-dl], [data-asset]");
      if (!el || !/\/releases\/download\//.test(el.href)) return;   // the releases page: GitHub explains
      const which = sys(el);
      done.querySelectorAll("[data-for]").forEach((ol) => (ol.hidden = ol.dataset.for !== which));
      done.hidden = false;
      requestAnimationFrame(() => done.classList.add("is-open"));
    });
    done.querySelector(".dl-close").addEventListener("click", close);
    done.querySelector(".dl-more a").addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !done.hidden) close(); });
  }

  // Links without a found file keep pointing at the releases page.
  document.querySelectorAll("[data-asset]:not([href])").forEach((el) => (el.href = RELEASES));

  /* ---------- Tabs: what you can find ---------- */
  // Without JS every panel shows, one after the other. With JS, one at a time;
  // arrow keys, Home and End move between tabs (WAI-ARIA tabs pattern).
  document.querySelectorAll("[data-tabs]").forEach((box) => {
    const tabs = [...box.querySelectorAll('[role="tab"]')];
    const show = (tab, focus) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute("aria-controls"));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => show(t));
      t.addEventListener("keydown", (e) => {
        const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
        if (j === undefined) return;
        e.preventDefault();
        show(tabs[(j + tabs.length) % tabs.length], true);
      });
    });
    box.classList.add("is-ready");
    show(tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0]);
  });

  /* ---------- Motion: glass header, reveal on scroll, tilt, parallax ---------- */
  // Everything here is decoration: without JS, or with reduced motion, the page is complete and still.

  const header = document.querySelector(".site-header");
  const onScroll = () => header && header.classList.toggle("is-stuck", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const still = () => reduceMotion.matches;

  // Reveal: blocks rise into place once, as they enter the screen.
  const revealables = document.querySelectorAll(
    ".section-head, .row > *, .items > *, .split > *, .facts > *, .platform, .limits li, .faq details, .query, .hero-stage .media, .section > .wrap > .media, .ui-langs, .tile, .page-head .wrap > *, .step, .ex, .num-grid li, .more-card"
  );
  if ("IntersectionObserver" in window && !still()) {
    document.documentElement.classList.add("motion");
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target;
        // Siblings that arrive together come in one after the other.
        const i = [...el.parentElement.children].indexOf(el);
        el.style.setProperty("--d", Math.min(i, 5) * 70 + "ms");
        el.classList.add("is-in");
        seen.unobserve(el);
      }
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
    revealables.forEach((el) => { el.classList.add("reveal"); seen.observe(el); });
  }

  // Tilt: app shots lean a little toward the pointer, then spring back.
  if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    document.querySelectorAll(".media").forEach((m) => {
      m.addEventListener("pointermove", (e) => {
        if (still()) return;
        const r = m.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        m.style.setProperty("--rx", (-y * 3).toFixed(2) + "deg");
        m.style.setProperty("--ry", (x * 4).toFixed(2) + "deg");
        m.classList.add("is-tilting");
      });
      m.addEventListener("pointerleave", () => {
        m.style.setProperty("--rx", "0deg");
        m.style.setProperty("--ry", "0deg");
        m.classList.remove("is-tilting");
      });
    });
  }

  // Parallax: the hero shot drifts up slightly slower than the page.
  const stage = document.querySelector(".hero-stage .media");
  if (stage) {
    let ticking = false;
    const drift = () => {
      ticking = false;
      if (still()) return stage.style.removeProperty("--py");
      const y = Math.min(window.scrollY, window.innerHeight);
      stage.style.setProperty("--py", (y * -0.06).toFixed(1) + "px");
    };
    window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(drift); } }, { passive: true });
  }

  // Hero: a search typed live, then its files. Wide screens only; still when motion is reduced.
  const demo = document.querySelector(".hero-demo");
  if (demo && demo.dataset.demo) {
    const runs = JSON.parse(demo.dataset.demo);
    const qEl = demo.querySelector(".hd-q");
    const list = demo.querySelector(".hd-list");
    const ICONS = {
      pdf: ["#e5877a", '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>'],
      doc: ["#8ab4f8", '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/>'],
      mail: ["#c3b3f0", '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>'],
      img: ["#f0a3c8", '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>'],
      sheet: ["#8fd3ab", '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/>'],
    };
    const row = ([kind, name, snip]) => {
      const [color, paths] = ICONS[kind] || ICONS.doc;
      const li = document.createElement("li");
      li.innerHTML = `<span class="hd-ico" style="color:${color}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg></span><span class="hd-name"></span><span class="hd-snip">${snip}</span>`;
      li.querySelector(".hd-name").textContent = name;
      return li;
    };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const show = (run) => { qEl.textContent = run.q; list.replaceChildren(...run.r.map(row)); list.querySelectorAll("li").forEach((li) => li.classList.add("in")); };
    if (reduceMotion.matches) show(runs[0]);
    else (async () => {
      for (let i = 0; ; i = (i + 1) % runs.length) {
        const run = runs[i];
        list.replaceChildren(); qEl.textContent = "";
        for (const ch of run.q) { qEl.textContent += ch; await wait(55 + Math.random() * 45); }
        await wait(260);
        const items = run.r.map(row); list.replaceChildren(...items);
        for (const li of items) { await wait(90); li.classList.add("in"); }
        await wait(3600);
        while (document.hidden) await wait(500);
      }
    })();
  }
})();
