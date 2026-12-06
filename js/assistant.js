// The AI tab: where an operator would talk to an AI agent. The real one would
// be an agent spoken to over ACP (the Agent Client Protocol), with the
// command registry as its tools. Here it's ELIZA: a stand-in to try the panel,
// not an assistant. It answers by reflecting what you say back at you, except
// for a few phrases that run a view-only command, to show an agent driving
// the GCS through the same registry as the palette.

(function () {
  const { el } = GCS.util;

  // ---- ELIZA -----------------------------------------------------------------

  const REFLECT = {
    i: "you", me: "you", my: "your", mine: "yours", am: "are", "i'm": "you're", "i've": "you've", "i'll": "you'll",
    you: "I", your: "my", yours: "mine", are: "am", "you're": "I'm", "you've": "I've", "you'll": "I'll", myself: "yourself",
  };
  const reflect = (t) => t.split(/\s+/).map((w) => REFLECT[w.toLowerCase()] ?? w).join(" ").replace(/[.!?]+$/, "");

  // First match wins; $1 is the reflected capture.
  const RULES = [
    [/\b(hello|hi|hey)\b/i, ["Hello. What's on your mind?", "Hi. How is the operation going?"]],
    [/\b(drone|uav|robot|mu-\d+)\b.*\b(lost|crash|down|gone)\b/i, ["How does losing it make you feel?", "Was it the radio link, do you think?"]],
    [/\b(drone|uav|robot|mu-\d+|camera|cam-\w+)\b/i, ["Tell me more about the robots.", "Do the robots worry you?", "What would you like the robots to do?"]],
    [/\b(link|mesh|radio|signal)\b/i, ["Links come and go. Does that trouble you?", "What do you think is between you and it?"]],
    [/\b(battery|charge|power)\b/i, ["Batteries run down. How long do you have?", "Is it the battery that concerns you, or what happens after?"]],
    [/\b(alert|alarm|warning)\b/i, ["Why do you think that alert came up?", "Have you acknowledged how it makes you feel?"]],
    [/^i need (.*)/i, ["Why do you need $1?", "Would it really help you to get $1?"]],
    [/^i want (.*)/i, ["What would it mean to you if you got $1?", "Why do you want $1?"]],
    [/^i (?:feel|am feeling) (.*)/i, ["Do you often feel $1?", "When did you start feeling $1?"]],
    [/^i am (.*)/i, ["How long have you been $1?", "Why do you tell me you're $1?"]],
    [/^i'm (.*)/i, ["How does being $1 make you feel?", "Why are you $1?"]],
    [/^(?:can|could) you (.*)/i, ["What makes you think I can $1?", "If I could $1, what then?"]],
    [/^why (?:don't|can't) you (.*)/i, ["Do you really think I don't $1?", "Perhaps I will $1 in good time."]],
    [/\bbecause\b/i, ["Is that the real reason?", "What other reasons come to mind?"]],
    [/\b(sorry|apologi[sz]e)\b/i, ["There's no need to apologize.", "What feelings do you have when you apologize?"]],
    [/\byes\b/i, ["You seem quite sure.", "I see. Go on."]],
    [/\bno\b/i, ["Why not?", "Are you saying no just to be negative?"]],
    [/\?$/, ["Why do you ask?", "What do you think?", "Does that question interest you?"]],
    [/(.*)/, ["Please, go on.", "I see. And how does that make you feel?", "Tell me more.", "Why do you say \"$1\"?"]],
  ];
  const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
  function eliza(text) {
    for (const [re, replies] of RULES) {
      const m = text.trim().match(re);
      if (m) return pick(replies).replace("$1", reflect(m[1] ?? m[0]));
    }
  }

  // ---- Commands it may run ---------------------------------------------------------
  //
  // Only commands that change what you're looking at, never the robots,
  // tasks or alerts: those a real agent could run without asking. Each rule
  // finds the command and its arguments from what was said, or returns null.

  const W = GCS.world;
  const C = () => GCS.commands;
  // A robot by its full path (sim/mu-3) or just its hostname (mu-3).
  const robotIn = (t) => W.robots.find((r) => new RegExp(`(^|[^\\w/-])(${W.NS}/)?${r.id.split("/").pop()}\\b`, "i").test(t));
  const taskIn = (t) => W.areas.find((a) => new RegExp(`\\b${a.id}\\b`, "i").test(t));

  const ACTIONS = [
    // "show me TK-2 as yaml", "TK-1's data"
    (t) => /\b(yaml|data)\b/i.test(t) && taskIn(t) && ["area.data", { op: taskIn(t) }],
    // "show me TK-2", "where is TK-1"
    (t) => /\b(show|where|find|go to|take me)\b/i.test(t) && taskIn(t) && ["area.focus", { op: taskIn(t) }],
    // "show me mu-4's camera", "what does cam-mast see"
    (t) => /\b(camera|see|seeing|look|view|feed)\b/i.test(t) && robotIn(t) && !GCS.state.peek && ["robot.peek", { robot: robotIn(t) }],
    // "close the camera", "stop peeking"
    (t) => /\b(close|hide|stop)\b.*\b(camera|peek)/i.test(t) && GCS.state.peek && ["robot.peek", { robot: W.robot(GCS.state.peek) }],
    // "where is sim/mu-3", "find cam-harbour"
    (t) => /\b(where|find|show|select)\b/i.test(t) && robotIn(t) && [`robot.select.${robotIn(t).id}`, {}],
    // "show everything", "fit all", "zoom out"
    (t) => /\b(everything|all robots|fit|zoom out|whole)\b/i.test(t) && ["view.fit", {}],
    // "what's wrong", "next alert"
    (t) => /\b(alert|alarm|what's wrong|whats wrong|problem)s?\b/i.test(t) && W.alerts.some((a) => !a.acked) && ["alert.next", {}],
    // "north up"
    (t) => /\bnorth\b/i.test(t) && ["view.north", {}],
  ];

  // The command to run for what was said, if any, and only if it can run now.
  function action(text) {
    for (const rule of ACTIONS) {
      const hit = rule(text);
      if (!hit) continue;
      const cmd = C().get(hit[0]);
      if (cmd && C().exists(cmd)) return { cmd, args: hit[1] };
    }
    return null;
  }

  // ---- Conversation --------------------------------------------------------------

  const messages = [
    {
      who: "ai",
      text: "Hello, I'm the assistant: ELIZA standing in for a real agent, so I won't fly anything. I can show you things, though: pick from Examples below.",
    },
  ];
  let thinking = false;
  let list = null;
  let input = null;

  function send(text) {
    if (!text.trim() || thinking) return;
    messages.push({ who: "me", text });
    thinking = true;
    draw();
    setTimeout(() => {
      thinking = false;
      const act = action(text);
      if (act) {
        // Through the registry, like the palette: it shows in History.
        // Selecting something switches the panel to follow it; stay here,
        // since this is where the conversation is.
        const tab = GCS.state.rosterTab;
        const before = GCS.state.history[0];
        C().execute(act.cmd, act.args, { via: "assistant" });
        GCS.state.rosterTab = tab;
        GCS.state.showRoster = true;
        // Shown as it is in History: the entry the run just made.
        const ran = GCS.state.history[0];
        if (ran && ran !== before) messages.push({ who: "ai", ran });
        else messages.push({ who: "ai", text: `I couldn't run ${C().title(act.cmd, act.args)} just now.` });
      } else messages.push({ who: "ai", text: eliza(text) });
      draw();
      GCS.ui.update();
    }, 500 + Math.random() * 700);
  }

  function draw() {
    if (!list) return;
    list.replaceChildren(
      ...messages.map((m) => (m.ran ? GCS.ui.commandCard(m.ran) : el("div", `msg ${m.who}`, m.text))),
      ...(thinking ? [el("div", "msg ai thinking", "…")] : []),
    );
    list.scrollTop = list.scrollHeight;
  }

  // Things to try, for the Examples menu: the ones that run a command first.
  const EXAMPLES = [
    "Where is sim/mu-3?",
    "Show me TK-2",
    "What does sim/cam-mast see?",
    "Close the camera",
    "Show TK-1 as YAML",
    "What's wrong?",
    "Show everything",
    "North up",
    "I'm worried about the batteries",
    "Hello",
  ];

  // Built once: rebuilding would lose what's being typed.
  function render(sec) {
    if (sec.childElementCount) return;
    const head = el("div", "panel-title");
    head.append(el("span", "", "Assistant"), el("span", "muted", "mock · ELIZA, not an AI"));
    list = el("div", "chat");
    const form = el("form", "chat-form");
    input = el("input");
    input.placeholder = "Say something…";
    input.autocomplete = "off";
    const go = el("button", "", "Send");
    go.type = "submit";
    // Examples: picking one puts it in the box, to send or change first.
    const ex = el("select", "chat-examples");
    ex.title = "Examples to try";
    ex.append(el("option", "", "Examples…"), ...EXAMPLES.map((t) => el("option", "", t)));
    ex.onchange = () => {
      if (ex.selectedIndex > 0) input.value = ex.value;
      ex.selectedIndex = 0;
      input.focus();
    };
    form.append(input, go);
    form.onsubmit = (e) => {
      e.preventDefault();
      send(input.value);
      input.value = "";
    };
    // Esc leaves the box, so the map's keys work again.
    // (A listener, not onkeydown: an onkeydown that returns false cancels
    // the key, which is every key here but Escape.)
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") input.blur();
    });
    sec.append(head, list, ex, form);
    draw();
  }

  GCS.assistant = { render, send };
})();
