// ── State ─────────────────────────────────────────────────────────
let allErrors       = [];
let activeFilter    = "all";
let debounceTimer   = null;
let lastCheckedText = "";
let popupHideTimer  = null;   // delay before hiding so user can move into popup

// ── DOM refs ───────────────────────────────────────────────────────
const editor          = document.getElementById("editor");
const checkBtn        = document.getElementById("checkBtn");
const clearBtn        = document.getElementById("clearBtn");
const suggestionsList = document.getElementById("suggestionsList");
const wordCountEl     = document.getElementById("wordCount");
const sentenceCountEl = document.getElementById("sentenceCount");
const scoreNumberEl   = document.getElementById("scoreNumber");
const scoreArcEl      = document.getElementById("scoreArc");
const statusDot       = document.getElementById("statusDot");
const statusLabel     = document.getElementById("statusLabel");
const popupBox        = document.getElementById("suggestionPopup");
const correctedBox    = document.getElementById("correctedOutput");
const correctedText   = document.getElementById("correctedText");
const copyBtn         = document.getElementById("copyBtn");

// ── Typing: update counts + schedule check after user pauses ──────
editor.addEventListener("input", () => {
  const text = editor.innerText;

  const words     = text.trim() ? text.trim().split(/\s+/).length : 0;
  const sentences = (text.match(/[.!?]+/g) || []).length;
  wordCountEl.textContent     = `${words} word${words !== 1 ? "s" : ""}`;
  sentenceCountEl.textContent = `${sentences} sentence${sentences !== 1 ? "s" : ""}`;

  clearTimeout(debounceTimer);

  if (!text.trim()) {
    allErrors = [];
    lastCheckedText = "";
    renderSuggestions([]);
    setStatus("ready", "Ready");
    correctedBox.style.display = "none";
    return;
  }

  setStatus("loading", "...");
  debounceTimer = setTimeout(async () => {
    const plain = editor.innerText.trim();
    if (plain === lastCheckedText) return;
    await runCheck(plain, false);
  }, 1200);
});

// ── Manual Check Writing ───────────────────────────────────────────
checkBtn.addEventListener("click", async () => {
  const plain = editor.innerText.trim();
  if (!plain) return;
  clearTimeout(debounceTimer);
  await runCheck(plain, true);
});

// ── Core check ────────────────────────────────────────────────────
async function runCheck(text, showCorrection) {
  checkBtn.disabled = true;
  setStatus("loading", "Checking...");

  try {
    const res  = await fetch("/check", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ text, show_correction: showCorrection }),
    });
    const data = await res.json();
    allErrors       = data.errors || [];
    lastCheckedText = text;

    applyHighlights(text, allErrors);
    renderSuggestions(allErrors);
    updateScore(data.stats || {});
    setStatus("ready", `${allErrors.length} issue${allErrors.length !== 1 ? "s" : ""} found`);

    if (showCorrection && data.corrected) {
      correctedText.textContent  = data.corrected;
      correctedBox.style.display = "block";
    }
  } catch (err) {
    setStatus("error", "Connection error");
    console.error(err);
  } finally {
    checkBtn.disabled = false;
  }
}

// ── Apply highlights ───────────────────────────────────────────────
function applyHighlights(plainText, errors) {
  const sorted   = [...errors].sort((a, b) => a.offset - b.offset);
  const fragment = document.createDocumentFragment();
  let cursor = 0;

  for (const err of sorted) {
    const start = err.offset;
    const end   = err.offset + err.length;
    if (start < cursor || start < 0 || end > plainText.length) continue;

    if (start > cursor) {
      fragment.appendChild(document.createTextNode(plainText.slice(cursor, start)));
    }

    const span = document.createElement("span");
    span.className   = "err-highlight";
    span.dataset.cat = err.category;
    span.dataset.id  = err.id;
    span.textContent = plainText.slice(start, end);

    // ── HOVER triggers popup (Grammarly style) ──────────────────
    span.addEventListener("mouseenter", (e) => {
      clearTimeout(popupHideTimer);           // cancel any pending hide
      showHoverCard(err, span);
      activateError(err.id);
    });

    span.addEventListener("mouseleave", () => {
      // Short delay so user can move mouse into the popup card itself
      popupHideTimer = setTimeout(() => {
        if (!popupBox.matches(":hover")) hidePopup();
      }, 180);
    });

    // Keep click-to-apply still working (clicking a chip applies it)
    span.addEventListener("click", (e) => {
      e.stopPropagation();
      activateError(err.id);
    });

    fragment.appendChild(span);
    cursor = end;
  }

  if (cursor < plainText.length) {
    fragment.appendChild(document.createTextNode(plainText.slice(cursor)));
  }

  editor.innerHTML = "";
  editor.appendChild(fragment);
  moveCursorToEnd(editor);
}

// ── Move cursor to end ─────────────────────────────────────────────
function moveCursorToEnd(el) {
  try {
    el.focus();
    const range = document.createRange();
    const sel   = window.getSelection();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch(e) {}
}

// ── Grammarly-style hover card ─────────────────────────────────────
function showHoverCard(err, anchorEl) {
  popupBox.innerHTML = "";
  popupBox.className = "suggestion-popup hover-card";

  // ── Label row (e.g. "Correct your spelling") ──────────────────
  const labelMap = {
    Spelling:    "Correct your spelling",
    Grammar:     "Fix grammar issue",
    Punctuation: "Fix punctuation",
    Clarity:     "Improve clarity",
    Style:       "Improve style",
  };
  const labelText = labelMap[err.category] || err.message;

  const label = document.createElement("p");
  label.className   = "hc-label";
  label.textContent = labelText;
  popupBox.appendChild(label);

  // ── Primary suggestion (bold blue, Grammarly style) ────────────
  if (err.suggestions && err.suggestions.length) {
    const primary = document.createElement("div");
    primary.className   = "hc-primary";
    primary.textContent = err.suggestions[0];
    primary.title       = "Click to apply";
    primary.addEventListener("click", () => {
      applySuggestion(err.id, err.suggestions[0]);
      hidePopup();
    });
    popupBox.appendChild(primary);

    // Extra suggestions as smaller chips (if more than one)
    if (err.suggestions.length > 1) {
      const extras = document.createElement("div");
      extras.className = "hc-extras";
      err.suggestions.slice(1).forEach(s => {
        const chip = document.createElement("span");
        chip.className   = "hc-chip";
        chip.textContent = s;
        chip.addEventListener("click", () => {
          applySuggestion(err.id, s);
          hidePopup();
        });
        extras.appendChild(chip);
      });
      popupBox.appendChild(extras);
    }
  } else {
    // No suggestion available — show the raw message instead
    const noSug = document.createElement("p");
    noSug.className   = "hc-no-suggestion";
    noSug.textContent = err.message;
    popupBox.appendChild(noSug);
  }

  // ── Divider ────────────────────────────────────────────────────
  const divider = document.createElement("hr");
  divider.className = "hc-divider";
  popupBox.appendChild(divider);

  // ── Dismiss button ─────────────────────────────────────────────
  const dismiss = document.createElement("button");
  dismiss.className = "hc-dismiss";
  dismiss.innerHTML = `<span class="hc-dismiss-icon">🗑</span> Dismiss`;
  dismiss.addEventListener("click", () => {
    dismissError(err.id);
    hidePopup();
  });
  popupBox.appendChild(dismiss);

  // ── Position below the underlined span ────────────────────────
  const rect       = anchorEl.getBoundingClientRect();
  const editorRect = editor.getBoundingClientRect();
  popupBox.style.left    = `${rect.left - editorRect.left}px`;
  popupBox.style.top     = `${rect.bottom - editorRect.top + 8}px`;
  popupBox.style.display = "block";

  // Keep popup open when mouse moves into it
  popupBox.addEventListener("mouseenter", () => clearTimeout(popupHideTimer));
  popupBox.addEventListener("mouseleave", () => {
    popupHideTimer = setTimeout(hidePopup, 120);
  });
}

function hidePopup() {
  popupBox.style.display = "none";
  popupBox.className     = "suggestion-popup";
}

// Close popup when clicking anywhere outside
document.addEventListener("click", (e) => {
  if (!popupBox.contains(e.target) && !e.target.classList.contains("err-highlight")) {
    hidePopup();
  }
});

// ── Dismiss an error (remove underline, keep text) ─────────────────
function dismissError(id) {
  const span = editor.querySelector(`[data-id="${id}"]`);
  if (span) span.replaceWith(document.createTextNode(span.textContent));
  allErrors = allErrors.filter(e => e.id !== id);
  renderSuggestions(allErrors);
  updateScore({ score: Math.max(0, 100 - allErrors.length * 5) });
}

// ── Copy corrected text ────────────────────────────────────────────
copyBtn.addEventListener("click", () => {
  navigator.clipboard.writeText(correctedText.textContent).then(() => {
    copyBtn.textContent = "Copied!";
    setTimeout(() => copyBtn.textContent = "Copy", 1500);
  });
});

// ── Clear ──────────────────────────────────────────────────────────
clearBtn.addEventListener("click", () => {
  editor.innerHTML   = "";
  allErrors          = [];
  lastCheckedText    = "";
  correctedBox.style.display = "none";
  hidePopup();
  suggestionsList.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">&#10022;</div>
      <p>Start typing — errors will appear automatically.</p>
    </div>`;
  updateScore({});
  setStatus("ready", "Ready");
  wordCountEl.textContent     = "0 words";
  sentenceCountEl.textContent = "0 sentences";
});

// ── Category pills ─────────────────────────────────────────────────
document.getElementById("categoryPills").addEventListener("click", (e) => {
  const pill = e.target.closest(".pill");
  if (!pill) return;
  document.querySelectorAll(".pill").forEach(p => p.classList.remove("active"));
  pill.classList.add("active");
  activeFilter = pill.dataset.cat;
  renderSuggestions(allErrors);
});

// ── Sidebar cards ──────────────────────────────────────────────────
function renderSuggestions(errors) {
  const filtered = activeFilter === "all"
    ? errors
    : errors.filter(e => e.category === activeFilter);

  if (!filtered.length) {
    suggestionsList.innerHTML = `<div class="empty-state"><div class="empty-icon">&#10003;</div><p>No ${activeFilter === "all" ? "" : activeFilter + " "}issues found!</p></div>`;
    return;
  }

  suggestionsList.innerHTML = "";
  filtered.forEach(err => {
    const card = document.createElement("div");
    card.className   = "suggestion-card";
    card.dataset.cat = err.category;
    card.dataset.id  = err.id;

    const top   = document.createElement("div");
    top.className = "card-top";
    const badge = document.createElement("span");
    badge.className   = `card-badge ${err.category}`;
    badge.textContent = err.category;
    top.appendChild(badge);

    const msg = document.createElement("div");
    msg.className   = "card-message";
    msg.textContent = err.message;

    card.appendChild(top);
    card.appendChild(msg);

    if (err.suggestions && err.suggestions.length) {
      const chips = document.createElement("div");
      chips.className = "card-suggestions";
      err.suggestions.forEach(s => {
        const chip = document.createElement("span");
        chip.className   = "suggestion-chip";
        chip.textContent = s;
        chip.addEventListener("click", (e) => { e.stopPropagation(); applySuggestion(err.id, s); });
        chips.appendChild(chip);
      });
      card.appendChild(chips);
    }

    card.addEventListener("click", () => activateError(err.id));
    suggestionsList.appendChild(card);
  });
}

// ── Activate ───────────────────────────────────────────────────────
function activateError(id) {
  document.querySelectorAll(".err-highlight").forEach(el => el.classList.remove("active"));
  const editorEl = editor.querySelector(`[data-id="${id}"]`);
  if (editorEl) { editorEl.classList.add("active"); editorEl.scrollIntoView({ behavior: "smooth", block: "center" }); }

  document.querySelectorAll(".suggestion-card").forEach(el => el.classList.remove("active"));
  const card = suggestionsList.querySelector(`[data-id="${id}"]`);
  if (card) { card.classList.add("active"); card.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
}

// ── Apply suggestion ───────────────────────────────────────────────
function applySuggestion(id, suggestion) {
  const span = editor.querySelector(`[data-id="${id}"]`);
  if (!span) return;
  span.replaceWith(document.createTextNode(suggestion));
  allErrors = allErrors.filter(e => e.id !== id);
  renderSuggestions(allErrors);
  updateScore({ score: Math.max(0, 100 - allErrors.length * 5) });
}

// ── Score ──────────────────────────────────────────────────────────
function updateScore(stats) {
  const score = stats.score != null ? stats.score : null;
  scoreNumberEl.textContent = score !== null ? score : "-";
  scoreArcEl.setAttribute("stroke-dasharray", `${score || 0}, 100`);
  scoreArcEl.style.stroke = score >= 80 ? "#3ecf68" : score >= 50 ? "#f5a623" : "#f5655b";
  if (stats.word_count     != null) wordCountEl.textContent     = `${stats.word_count} word${stats.word_count !== 1 ? "s" : ""}`;
  if (stats.sentence_count != null) sentenceCountEl.textContent = `${stats.sentence_count} sentence${stats.sentence_count !== 1 ? "s" : ""}`;
}

// ── Status ─────────────────────────────────────────────────────────
function setStatus(state, label) {
  statusDot.className     = `status-dot ${state}`;
  statusLabel.textContent = label;
}
