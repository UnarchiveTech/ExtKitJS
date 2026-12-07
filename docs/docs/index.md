---
layout: page
title: extkit — Bun-Native Web Extension Framework
---

<div class="ek-landing">
  <section class="ek-hero-grid" aria-labelledby="ek-hero-heading">
    <div>
      <div class="ek-badge">extkitjs · Built for Bun 1.4+ &amp; oxc-parser</div>
      <h1 id="ek-hero-heading" class="ek-hero-title">
        Ship browser extensions <span>22.3x faster.</span>
      </h1>
      <p class="ek-hero-sub">
        Build, test, audit, live-control, and package Chrome, Firefox, Safari, Android, and HarmonyOS extensions from one zero-boilerplate codebase.
      </p>
      <div class="ek-cta-row">
        <a class="ek-btn-primary" href="/guide/installation">Get Started</a>
        <a class="ek-btn-secondary" href="/guide/migration-from-wxt">Migrate from WXT / Plasmo</a>
      </div>
      <div class="ek-install-pill">
        <code id="ek-install-cmd">bunx extkit init my-extension</code>
        <span class="ek-copy-wrap">
          <button type="button" class="ek-copy-btn" command="--copy" commandfor="ek-install-cmd" aria-label="Copy install command">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
          <span class="ek-copy-tip" role="status"></span>
        </span>
      </div>
    </div>

    <div class="ek-terminal" aria-label="Example extkit multi-target build output">
      <div class="ek-terminal-bar">
        <span class="ek-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span>extkit build --targets chrome-mv3,firefox-mv2,safari-mv3</span>
      </div>
      <pre><code><span class="ek-t-prompt">$</span> extkit build --targets chrome-mv3,firefox-mv2,safari-mv3
<span class="ek-t-ok">✓</span> chrome-mv3   dist/chrome-mv3   <span class="ek-t-dim">78ms</span>
<span class="ek-t-ok">✓</span> firefox-mv2  dist/firefox-mv2  <span class="ek-t-dim">81ms</span>
<span class="ek-t-ok">✓</span> safari-mv3   dist/safari-mv3   <span class="ek-t-dim">84ms</span>

<span class="ek-t-prompt">$</span> extkit audit --json
<span class="ek-t-ok">✓</span> 0 blockers · 0 permission escalations · MV3 CSP clean</code></pre>
    </div>
  </section>

  <section class="ek-section" aria-labelledby="ek-bench-heading">
    <h2 id="ek-bench-heading" class="ek-section-title">Built for speed, not Vite overhead</h2>
    <p class="ek-section-desc">42x fewer dependencies than Vite/WXT using Bun.build(), Bun.Image, Bun.JSONC, and oxc-parser.</p>
    <div class="ek-bench-grid">
      <div class="ek-bench-row">
        <strong>extkitjs</strong>
        <div class="ek-bench-track"><div class="ek-bench-fill is-extkit" style="width: 6%"></div></div>
        <span>~0.08s (22.3x)</span>
      </div>
      <div class="ek-bench-row">
        <span>WXT (Vite)</span>
        <div class="ek-bench-track"><div class="ek-bench-fill" style="width: 78%"></div></div>
        <span>~1.8s</span>
      </div>
      <div class="ek-bench-row">
        <span>Plasmo / Parcel</span>
        <div class="ek-bench-track"><div class="ek-bench-fill" style="width: 100%"></div></div>
        <span>~2.4s+</span>
      </div>
    </div>
  </section>

  <section class="ek-section" aria-labelledby="ek-migrate-heading">
    <h2 id="ek-migrate-heading" class="ek-section-title">Start fresh or migrate in one command</h2>
    <p class="ek-section-desc">Zero-move compatibility and automated migration for WXT, Plasmo, and Extension.js projects.</p>
    <div class="ek-tabs-shell">
      <div class="ek-tablist" role="tablist" focusgroup="tablist nomemory" aria-label="Project setup options">
        <button type="button" id="ek-tab-fresh" aria-selected="true" focusgroupstart>Fresh Project</button>
        <button type="button" id="ek-tab-wxt">From WXT</button>
        <button type="button" id="ek-tab-plasmo">From Plasmo</button>
        <button type="button" id="ek-tab-extjs">From Extension.js</button>
      </div>
      <div class="ek-panels">
        <div role="tabpanel" aria-labelledby="ek-tab-fresh" tabindex="0">
          <div class="ek-panel-inner">
            <pre><code>bunx extkit init my-ext --template react-ts
cd my-ext &amp;&amp; bun run dev</code></pre>
          </div>
        </div>
        <div role="tabpanel" aria-labelledby="ek-tab-wxt" hidden="until-found">
          <div class="ek-panel-inner">
            <pre><code>bunx extkit migrate --from wxt --write
bunx extkit prepare &amp;&amp; bunx extkit build</code></pre>
          </div>
        </div>
        <div role="tabpanel" aria-labelledby="ek-tab-plasmo" hidden="until-found">
          <div class="ek-panel-inner">
            <pre><code># Zero-move Plasmo CSUI, @plasmohq/storage, @plasmohq/messaging &amp; targets
bunx extkit migrate --from plasmo --write</code></pre>
          </div>
        </div>
        <div role="tabpanel" aria-labelledby="ek-tab-extjs" hidden="until-found">
          <div class="ek-panel-inner">
            <pre><code>bunx extkit migrate --from extension --write
bunx extkit dev --open &amp;&amp; bunx extkit logs</code></pre>
          </div>
        </div>
      </div>
    </div>
  </section>

  <section class="ek-section" aria-labelledby="ek-pillars-heading">
    <h2 id="ek-pillars-heading" class="ek-section-title">Everything needed to build and ship</h2>
    <p class="ek-section-desc">A single toolchain replacing separate bundlers, polyfills, test runners, and store upload scripts.</p>
    <div class="ek-pillars">
      <article class="ek-pillar">
        <div class="ek-pillar-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
        </div>
        <h3>Entrypoints &amp; Frameworks</h3>
        <p>File-based <code>entrypoints/</code> with static <code>oxc-parser</code> extraction, React 19 Compiler, Svelte 5, Vue, Solid, Tailwind v4, and UnoCSS.</p>
        <a href="/guide/essentials/entrypoints">Explore entrypoints →</a>
      </article>
      <article class="ek-pillar">
        <div class="ek-pillar-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
        </div>
        <h3>Live Control Bridge &amp; Testing</h3>
        <p>Drive running sessions with <code>extkit reload</code>, <code>logs</code>, <code>eval</code>, and <code>navigate</code>, plus <code>fakeBrowser</code> and WebDriver BiDi fixtures.</p>
        <a href="/guide/essentials/control-bridge">Control bridge docs →</a>
      </article>
      <article class="ek-pillar">
        <div class="ek-pillar-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
        </div>
        <h3>Audit, Pack &amp; Ship Everywhere</h3>
        <p>Catch permission escalation and CSP blockers with <code>extkit audit</code>, build deterministic <code>.zip</code>/<code>.xpi</code> bundles, and target Safari, Android, and HarmonyOS.</p>
        <a href="/guide/essentials/target-browsers">Target browsers →</a>
      </article>
    </div>
  </section>
</div>
