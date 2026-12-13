    /* ============================================================
       Tree collapse — fold a subtree away and bring it back.
       Only tree diagrams carry the parent/children attributes this reads, so
       on every other type the module finds nothing and does nothing. The
       toggles are drawn here, at runtime, rather than by the renderer: a
       static export, a print or a pasted SVG has no script to drive them, and
       a button that does nothing is worse than no button. Collapsing hides
       geometry; it never moves a card, so the tidy layout the reader has
       already learned stays where it was.
       ============================================================ */
    Mirofy.tree = (function () {
      var container = document.querySelector('.diagram-container');
      var svg = container ? container.querySelector('svg') : null;
      var status = document.getElementById('tree-collapse-status');
      var svgNamespace = 'http://www.w3.org/2000/svg';
      var empty = { collapse: function () { return false; }, expand: function () { return false; }, reveal: function () { return false; }, collapsed: function () { return []; } };
      if (!svg || !svg.hasAttribute('data-tree-orientation')) return empty;

      var orientation = svg.getAttribute('data-tree-orientation');
      var nodes = {};
      var children = {};
      Array.prototype.forEach.call(svg.querySelectorAll('[data-node-id]'), function (node) {
        var id = node.getAttribute('data-node-id');
        nodes[id] = node;
        var parent = node.getAttribute('data-tree-parent');
        if (parent) (children[parent] = children[parent] || []).push(id);
      });
      var collapsedIds = {};
      var toggles = {};

      function labelOf(id) {
        return nodes[id] ? (nodes[id].getAttribute('data-node-label') || id) : id;
      }

      function descendants(id) {
        var out = [];
        var stack = (children[id] || []).slice();
        while (stack.length) {
          var next = stack.pop();
          out.push(next);
          Array.prototype.push.apply(stack, children[next] || []);
        }
        return out;
      }

      // A card is hidden when any ancestor is collapsed. Recomputed from the
      // collapsed set every time rather than toggled incrementally, so
      // expanding a parent never reveals a grandchild whose own parent is
      // still folded.
      function hiddenSet() {
        var hidden = {};
        Object.keys(collapsedIds).forEach(function (id) {
          descendants(id).forEach(function (child) { hidden[child] = true; });
        });
        return hidden;
      }

      function apply() {
        var hidden = hiddenSet();
        Object.keys(nodes).forEach(function (id) {
          var isHidden = !!hidden[id];
          if (isHidden) nodes[id].setAttribute('data-tree-hidden', '');
          else nodes[id].removeAttribute('data-tree-hidden');
          // A hidden card must leave the tab order too, or keyboard focus
          // lands on something the reader cannot see.
          if (isHidden) nodes[id].setAttribute('tabindex', '-1');
          else nodes[id].setAttribute('tabindex', '0');
          if (toggles[id]) {
            if (isHidden) toggles[id].setAttribute('data-tree-hidden', '');
            else toggles[id].removeAttribute('data-tree-hidden');
            toggles[id].setAttribute('tabindex', isHidden ? '-1' : '0');
          }
        });
        Array.prototype.forEach.call(svg.querySelectorAll('[data-edge-to]'), function (edge) {
          if (hidden[edge.getAttribute('data-edge-to')]) edge.setAttribute('data-tree-hidden', '');
          else edge.removeAttribute('data-tree-hidden');
        });
        Object.keys(toggles).forEach(function (id) {
          var folded = !!collapsedIds[id];
          var toggle = toggles[id];
          toggle.setAttribute('aria-expanded', folded ? 'false' : 'true');
          toggle.setAttribute('aria-label', viewerText(folded ? 'viewer.tree.expand' : 'viewer.tree.collapse', { label: labelOf(id) }));
          if (folded) toggle.setAttribute('data-tree-collapsed', '');
          else toggle.removeAttribute('data-tree-collapsed');
        });
      }

      function announce(key, id) {
        if (!status) return;
        status.textContent = viewerText(key, { label: labelOf(id), count: descendants(id).length });
      }

      function collapse(id) {
        if (!toggles[id] || collapsedIds[id]) return false;
        collapsedIds[id] = true;
        apply();
        announce('viewer.tree.collapsed', id);
        return true;
      }

      function expand(id) {
        if (!collapsedIds[id]) return false;
        delete collapsedIds[id];
        apply();
        announce('viewer.tree.expanded', id);
        return true;
      }

      // Unfold every ancestor of a card, so the finder or a link can land on
      // a card that is currently folded away.
      function reveal(id) {
        var changed = false;
        var cursor = nodes[id] ? nodes[id].getAttribute('data-tree-parent') : null;
        while (cursor) {
          if (collapsedIds[cursor]) { delete collapsedIds[cursor]; changed = true; }
          cursor = nodes[cursor] ? nodes[cursor].getAttribute('data-tree-parent') : null;
        }
        if (changed) apply();
        return changed;
      }

      function toggle(id) {
        return collapsedIds[id] ? expand(id) : collapse(id);
      }

      function cardBox(node) {
        var rect = node.querySelector('rect');
        return {
          x: Number(rect.getAttribute('x')),
          y: Number(rect.getAttribute('y')),
          width: Number(rect.getAttribute('width')),
          height: Number(rect.getAttribute('height'))
        };
      }

      function makeToggle(id) {
        var box = cardBox(nodes[id]);
        var x = orientation === 'left-right' ? box.x + box.width : box.x + box.width / 2;
        var y = orientation === 'left-right' ? box.y + box.height / 2 : box.y + box.height;
        var group = document.createElementNS(svgNamespace, 'g');
        group.setAttribute('class', 'tree-toggle no-print');
        group.setAttribute('data-tree-toggle-overlay', '');
        group.setAttribute('data-tree-toggle', id);
        group.setAttribute('tabindex', '0');
        group.setAttribute('role', 'button');
        group.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        group.innerHTML = '<circle r="7" class="tree-toggle-ring"/>'
          + '<path d="M -3.2 0 H 3.2" class="tree-toggle-glyph"/>'
          + '<path d="M 0 -3.2 V 3.2" class="tree-toggle-glyph tree-toggle-plus"/>';
        // The toggle is its own control: its click must not also reach the
        // diagram, where a click off a card clears the current focus.
        group.addEventListener('click', function (event) {
          event.stopPropagation();
          toggle(id);
        });
        group.addEventListener('keydown', function (event) {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          toggle(id);
        });
        return group;
      }

      Object.keys(children).forEach(function (id) {
        if (!nodes[id]) return;
        toggles[id] = makeToggle(id);
        svg.appendChild(toggles[id]);
      });
      apply();

      return {
        collapse: collapse,
        expand: expand,
        toggle: toggle,
        reveal: reveal,
        collapsed: function () { return Object.keys(collapsedIds); }
      };
    })();
