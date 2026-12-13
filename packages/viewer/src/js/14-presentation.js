
    /* ============================================================
       Presentation Stage — a shareable, viewport-filling live view.
       It changes only HTML layout and URL state; SVG semantics and export
       serialization remain untouched. Escape first clears an active guided
       view/focus, then exits the stage.
       ============================================================ */
    Mirofy.presentation = (function () {
      var html = document.documentElement;
      var btn = document.getElementById('btn-present');
      var label = document.getElementById('present-label');
      var previousScrollY = 0;

      function active() { return html.getAttribute('data-present') === 'true'; }

      function updateUrl(next) {
        try {
          var url = new URL(window.location.href);
          if (next) url.searchParams.set('present', '1');
          else url.searchParams.delete('present');
          history.replaceState(null, '', url.pathname + url.search + url.hash);
        } catch (_) {}
      }

      function render(next) {
        btn.setAttribute('aria-pressed', next ? 'true' : 'false');
        btn.title = viewerText(next ? 'viewer.present.exit.title' : 'viewer.present.enter.title');
        label.textContent = viewerText(next ? 'viewer.present.exit.label' : 'viewer.present.present');
        // Visible text leads the name so it is contained in it (WCAG 2.5.3).
        btn.setAttribute('aria-label', label.textContent + ': ' + viewerText(next ? 'viewer.present.exit' : 'viewer.present.enter'));
      }

      function setActive(next, options) {
        options = options || {};
        next = Boolean(next);
        if (next === active()) {
          render(next);
          return next;
        }
        if (next) {
          if (Mirofy.semanticLens && typeof Mirofy.semanticLens.clearPreview === 'function') Mirofy.semanticLens.clearPreview();
          previousScrollY = window.scrollY || 0;
          html.setAttribute('data-present', 'true');
          try { window.scrollTo(0, 0); } catch (_) {}
        } else {
          html.removeAttribute('data-present');
        }
        render(next);
        if (options.updateUrl !== false) updateUrl(next);
        requestAnimationFrame(function () {
          if (Mirofy.view && typeof Mirofy.view.reset === 'function') {
            Mirofy.view.reset({ automatic: true });
            requestAnimationFrame(function () {
              if (Mirofy.view && typeof Mirofy.view.sync === 'function') Mirofy.view.sync();
            });
          }
          if (!next && previousScrollY) {
            try { window.scrollTo(0, previousScrollY); } catch (_) {}
          }
        });
        return next;
      }

      function toggle() { return setActive(!active()); }

      render(active());
      btn.addEventListener('click', toggle);

      return {
        enter: function () { return setActive(true); },
        exit: function () { return setActive(false); },
        toggle: toggle,
        active: active
      };
    })();
