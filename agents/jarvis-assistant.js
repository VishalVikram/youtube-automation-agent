const axios = require('axios');
const { Logger } = require('../utils/logger');
const { AITextService } = require('../utils/ai-text-service');
const { KnowledgeBase } = require('../utils/knowledge-base');

/**
 * JarvisAssistant — a JARVIS-style personal assistant that plugs into the
 * YouTube Automation Agent.
 *
 * Capabilities (mirroring the demo it's modelled on):
 *   • Second Brain     — grounds answers in your own local notes & files
 *   • Live Web Research — keyless DuckDuckGo lookups for real-time questions
 *   • Morning Briefing  — aggregates date, pipeline, and knowledge status
 *   • Hot-swap Brain    — switch the underlying model/provider on command
 *
 * Everything degrades gracefully: with no AI key configured, the local
 * capabilities (second brain, briefing, brain listing) still work.
 */
class JarvisAssistant {
  constructor(db = null, credentials = null, options = {}) {
    this.db = db;
    this.credentials = credentials;
    this.logger = new Logger('JARVIS');
    this.name = process.env.JARVIS_NAME || 'JARVIS';
    this.ai = null;
    this.brain = new KnowledgeBase(options.knowledge);
    this.history = [];
    this.maxHistory = options.maxHistory || 20;
  }

  async initialize() {
    this.logger.info(`Booting ${this.name}...`);

    const creds = this.credentials
      ? { aiProvider: this.credentials.credentials?.aiProvider, gemini: this.credentials.credentials?.gemini }
      : {};
    this.ai = new AITextService(creds);

    await this.brain.index();

    const status = this.ai.isAvailable()
      ? `brain online (${this.ai.describe().provider} · ${this.ai.describe().model})`
      : 'running in local-only mode (no AI key configured)';
    this.logger.success(`${this.name} online — ${status}`);
    return true;
  }

  // ── Main entry point ──────────────────────────────────────────────────────

  async ask(message) {
    const text = (message || '').trim();
    if (!text) {
      return this._reply('general', "I'm listening. What do you need?");
    }

    const intent = this._detectIntent(text);
    this.logger.info(`Intent: ${intent} — "${text.slice(0, 60)}"`);

    let response;
    switch (intent) {
      case 'brain-swap':
        response = await this._handleBrainSwap(text);
        break;
      case 'briefing':
        response = await this._handleBriefing();
        break;
      case 'research':
        response = await this._handleResearch(text);
        break;
      case 'status':
        response = this._handleStatus();
        break;
      case 'knowledge':
      default:
        response = await this._handleKnowledge(text);
        break;
    }

    this._remember(text, response.text);
    return response;
  }

  _detectIntent(text) {
    const t = text.toLowerCase();

    if (/\b(hot[- ]?swap|switch (to|your)|use (claude|gemini|gpt|kimi|glm|mimo|openai|openrouter)|change (your )?brain|set (your )?brain)\b/.test(t)) {
      return 'brain-swap';
    }
    if (/\b(morning briefing|brief me|good morning|daily briefing|what'?s on today)\b/.test(t)) {
      return 'briefing';
    }
    if (/\b(search the web|web search|look up|research|find alternatives|latest|current|news about|who is|what is happening)\b/.test(t)) {
      return 'research';
    }
    if (/\b(status|who are you|which brain|what brain|system status|are you online)\b/.test(t)) {
      return 'status';
    }
    if (/\b(my notes|second brain|what do i know|my files|search my|in my knowledge|from my)\b/.test(t)) {
      return 'knowledge';
    }
    return 'knowledge';
  }

  // ── Hot-swap brain ────────────────────────────────────────────────────────

  async _handleBrainSwap(text) {
    const providers = this.ai.listProviders();
    const t = text.toLowerCase();

    // Map spoken aliases to provider keys.
    const aliases = {
      claude: 'openrouter', // Claude is reachable via OpenRouter in this stack
      anthropic: 'openrouter',
      gpt: 'openai',
      openai: 'openai',
      openrouter: 'openrouter',
      gemini: 'gemini',
      google: 'gemini',
      kimi: 'kimi',
      moonshot: 'kimi',
      mimo: 'mimo',
      xiaomi: 'mimo',
      glm: 'glm',
      zhipu: 'glm',
      grok: null, // not wired in this stack
    };

    let targetKey = null;
    let requestedModel = null;
    for (const [alias, key] of Object.entries(aliases)) {
      if (t.includes(alias)) {
        targetKey = key;
        if (alias === 'claude' || alias === 'anthropic') requestedModel = 'anthropic/claude-opus-4-8';
        break;
      }
    }

    if (targetKey === null) {
      const names = providers.map((p) => p.name).join(', ');
      return this._reply(
        'brain-swap',
        `I couldn't tell which brain you want. Available brains: ${names}. Try "switch to Gemini" or "hot-swap to Kimi".`,
        { providers }
      );
    }

    try {
      const result = this.ai.useProvider(targetKey, requestedModel ? { model: requestedModel } : {});
      return this._reply(
        'brain-swap',
        `Brain swapped. I'm now thinking with ${result.provider} (${result.model}).`,
        { brain: result }
      );
    } catch (error) {
      // Graceful: no key present. Report what's needed rather than crashing.
      const preset = providers.find((p) => p.key === targetKey);
      const envHint = preset ? ` Set ${preset.envKey} to activate it.` : '';
      return this._reply(
        'brain-swap',
        `I can route to ${preset ? preset.name : targetKey}, but that brain isn't powered up yet — no API key found.${envHint} Staying on ${this.ai.describe().provider || 'local-only mode'} for now.`,
        { brain: this.ai.describe(), error: error.message }
      );
    }
  }

  // ── Morning briefing ──────────────────────────────────────────────────────

  async _handleBriefing() {
    const now = new Date();
    const greeting = this._greetingForHour(now.getHours());
    const dateLine = now.toLocaleDateString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    });

    const kb = this.brain.stats();
    let pipeline = null;
    let upcoming = [];
    if (this.db) {
      try {
        pipeline = await this.db.getStats();
        upcoming = await this.db.getUpcomingSchedule(7);
      } catch (error) {
        this.logger.warn(`Briefing could not read the database: ${error.message}`);
      }
    }

    const lines = [];
    lines.push(`${greeting} It's ${dateLine}.`);
    lines.push(`Second Brain: ${kb.documents} document(s) indexed across ${kb.directories.length} location(s).`);
    if (pipeline) {
      lines.push(
        `Content pipeline: ${pipeline.strategies} strateg${pipeline.strategies === 1 ? 'y' : 'ies'}, ` +
        `${pipeline.scripts} script(s), ${pipeline.published} published, ${pipeline.productions} in production.`
      );
    }
    if (upcoming.length > 0) {
      lines.push(`You have ${upcoming.length} item(s) scheduled this week:`);
      upcoming.slice(0, 3).forEach((item) => {
        lines.push(`  • ${item.title} — ${new Date(item.publish_time).toLocaleString('en-US')}`);
      });
    } else if (this.db) {
      lines.push('Nothing is scheduled for the next 7 days.');
    }

    const activeBrain = this.ai.describe();
    lines.push(`Brain: ${activeBrain.available ? `${activeBrain.provider} (${activeBrain.model})` : 'local-only mode'}.`);

    let summary = lines.join('\n');

    // If a live brain is available, let it phrase the briefing conversationally.
    if (this.ai.isAvailable()) {
      try {
        const prompt = `You are ${this.name}, a concise personal assistant. Turn these facts into a short, warm spoken morning briefing (max 4 sentences). Do not invent facts.\n\n${summary}`;
        const spoken = await this.ai.generateText(prompt, { maxTokens: 300, temperature: 0.6 });
        if (spoken && spoken.trim()) summary = spoken.trim();
      } catch (error) {
        this.logger.warn(`Briefing narration failed, using raw summary: ${error.message}`);
      }
    }

    return this._reply('briefing', summary, { date: now.toISOString(), knowledge: kb, pipeline, upcoming });
  }

  _greetingForHour(hour) {
    if (hour < 12) return 'Good morning.';
    if (hour < 18) return 'Good afternoon.';
    return 'Good evening.';
  }

  // ── Live web research ─────────────────────────────────────────────────────

  async _handleResearch(text) {
    const query = text
      .replace(/\b(search the web|web search|look up|research|find|latest|current|news about|for me|please|jarvis)\b/gi, '')
      .trim() || text;

    let webResult = null;
    try {
      webResult = await this._webSearch(query);
    } catch (error) {
      this.logger.warn(`Web research failed: ${error.message}`);
    }

    if (!webResult || !webResult.abstract) {
      // Fall back to the second brain + AI so the user still gets something useful.
      const local = await this._handleKnowledge(text);
      const prefix = webResult
        ? "I couldn't find a solid web answer, so here's what I have locally.\n\n"
        : "Live web research is unavailable right now, so here's what I have locally.\n\n";
      return this._reply('research', prefix + local.text, { web: webResult, ...local.data });
    }

    let answer = `${webResult.abstract}`;
    if (webResult.related.length > 0) {
      answer += `\n\nRelated:\n${webResult.related.slice(0, 3).map((r) => `  • ${r}`).join('\n')}`;
    }
    if (webResult.source) answer += `\n\nSource: ${webResult.source}`;

    // Let the brain synthesise if available.
    if (this.ai.isAvailable()) {
      try {
        const prompt = `You are ${this.name}. A user asked: "${query}". Web research returned:\n\n${webResult.abstract}\n\nAnswer the user concisely (max 4 sentences) using only this information.`;
        const synth = await this.ai.generateText(prompt, { maxTokens: 350, temperature: 0.5 });
        if (synth && synth.trim()) answer = `${synth.trim()}\n\nSource: ${webResult.source || 'DuckDuckGo'}`;
      } catch (error) {
        this.logger.warn(`Research synthesis failed: ${error.message}`);
      }
    }

    return this._reply('research', answer, { query, web: webResult });
  }

  async _webSearch(query) {
    const url = 'https://api.duckduckgo.com/';
    const { data } = await axios.get(url, {
      params: { q: query, format: 'json', no_html: 1, skip_disambig: 1 },
      timeout: 8000,
    });

    const related = (data.RelatedTopics || [])
      .map((t) => (t.Text ? t.Text : t.Topics && t.Topics[0] ? t.Topics[0].Text : null))
      .filter(Boolean);

    return {
      abstract: data.AbstractText || data.Answer || '',
      source: data.AbstractURL || (data.AbstractSource ? data.AbstractSource : ''),
      heading: data.Heading || query,
      related,
    };
  }

  // ── Second-brain-grounded chat ────────────────────────────────────────────

  async _handleKnowledge(text) {
    const hits = this.brain.search(text, 5);

    if (!this.ai.isAvailable()) {
      if (hits.length === 0) {
        return this._reply('knowledge', "I don't have anything on that in your Second Brain yet, and no AI brain is configured to reason further.", { hits });
      }
      const listed = hits
        .map((h, i) => `${i + 1}. ${h.title}\n   ${h.snippet}\n   (${h.path})`)
        .join('\n\n');
      return this._reply('knowledge', `From your Second Brain:\n\n${listed}`, { hits });
    }

    const context = hits.length
      ? hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.snippet}`).join('\n\n')
      : '(no relevant local notes found)';

    const prompt = [
      `You are ${this.name}, a helpful personal assistant with access to the user's Second Brain (their local notes and files).`,
      `Answer the user's message. Prefer grounding your answer in the context below; if the context is empty or irrelevant, answer from general knowledge and say so briefly.`,
      '',
      `Context from Second Brain:\n${context}`,
      '',
      `User: ${text}`,
      `${this.name}:`,
    ].join('\n');

    try {
      const answer = await this.ai.generateText(prompt, { maxTokens: 600, temperature: 0.6 });
      return this._reply('knowledge', (answer || '').trim() || "I don't have a good answer for that.", { hits });
    } catch (error) {
      this.logger.error('Knowledge answer failed:', error);
      return this._reply('knowledge', `My brain hit an error: ${error.message}`, { hits, error: error.message });
    }
  }

  // ── Status ────────────────────────────────────────────────────────────────

  _handleStatus() {
    const brain = this.ai.describe();
    const kb = this.brain.stats();
    const text =
      `I'm ${this.name}. Brain: ${brain.available ? `${brain.provider} (${brain.model})` : 'local-only mode'}. ` +
      `Second Brain: ${kb.documents} document(s), ${kb.terms} terms indexed. ` +
      `Capabilities: second brain, web research, morning briefing, hot-swap brain.`;
    return this._reply('status', text, { brain, knowledge: kb });
  }

  // ── Public helpers used by the API / CLI ──────────────────────────────────

  async reindex() {
    return this.brain.index();
  }

  listBrains() {
    return this.ai ? this.ai.listProviders() : [];
  }

  currentBrain() {
    return this.ai ? this.ai.describe() : { available: false };
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  _reply(intent, text, data = {}) {
    return {
      assistant: this.name,
      intent,
      text,
      brain: this.ai ? this.ai.describe() : { available: false },
      data,
      timestamp: new Date().toISOString(),
    };
  }

  _remember(user, assistant) {
    this.history.push({ user, assistant, at: new Date().toISOString() });
    if (this.history.length > this.maxHistory) this.history.shift();
  }
}

module.exports = { JarvisAssistant };

// ── Standalone CLI ──────────────────────────────────────────────────────────
// Usage:
//   node agents/jarvis-assistant.js "brief me"
//   node agents/jarvis-assistant.js "switch to Gemini"
//   node agents/jarvis-assistant.js            (interactive REPL)
if (require.main === module) {
  const chalk = require('chalk');

  (async () => {
    require('dotenv').config();
    const jarvis = new JarvisAssistant();
    await jarvis.initialize();

    const arg = process.argv.slice(2).join(' ').trim();

    const printReply = (reply) => {
      console.log(chalk.cyan(`\n${jarvis.name}: `) + reply.text);
      console.log(chalk.gray(`  [intent: ${reply.intent} · brain: ${reply.brain.available ? reply.brain.provider : 'local-only'}]`));
    };

    if (arg) {
      printReply(await jarvis.ask(arg));
      return;
    }

    // Interactive REPL
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(chalk.cyan.bold(`\n🤖 ${jarvis.name} is online.`) + chalk.gray(' Type your request, or "exit" to quit.\n'));

    const loop = () => {
      rl.question(chalk.green('You: '), async (line) => {
        const input = line.trim();
        if (['exit', 'quit', 'bye'].includes(input.toLowerCase())) {
          console.log(chalk.cyan(`\n${jarvis.name}: Goodbye.`));
          rl.close();
          return;
        }
        try {
          printReply(await jarvis.ask(input));
        } catch (error) {
          console.log(chalk.red(`Error: ${error.message}`));
        }
        loop();
      });
    };
    loop();
  })().catch((error) => {
    console.error('JARVIS failed to start:', error);
    process.exit(1);
  });
}
