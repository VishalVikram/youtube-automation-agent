const fs = require('fs');
const path = require('path');
const { Logger } = require('./logger');

// File extensions the Second Brain will read as text.
const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.js', '.ts', '.py',
  '.html', '.css', '.yml', '.yaml', '.csv', '.srt', '.info',
]);

// Directories that are never worth indexing.
const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'logs', '.cache', 'dist', 'build', 'coverage',
]);

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'as', 'are', 'was',
  'were', 'been', 'be', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'could', 'should', 'of', 'to', 'in', 'for', 'with', 'that', 'this',
  'it', 'i', 'you', 'we', 'they', 'what', 'who', 'when', 'where', 'why', 'how',
  'my', 'your', 'about', 'from', 'or', 'not', 'but', 'if', 'so', 'me',
]);

/**
 * KnowledgeBase — JARVIS's "Second Brain".
 *
 * Walks one or more local directories, reads text-like files, and builds an
 * in-memory inverted index so the assistant can answer questions grounded in
 * the user's own scattered notes and project files. No external services and
 * no dependencies beyond Node's stdlib.
 */
class KnowledgeBase {
  constructor(options = {}) {
    this.logger = new Logger('SecondBrain');
    const configured = process.env.JARVIS_KNOWLEDGE_DIR
      ? process.env.JARVIS_KNOWLEDGE_DIR.split(path.delimiter).filter(Boolean)
      : [];
    this.baseDirs = options.baseDirs || [
      ...configured,
      path.join(__dirname, '..', 'knowledge'),
    ];
    this.maxFileBytes = options.maxFileBytes || 512 * 1024; // 512KB per file
    this.maxFiles = options.maxFiles || 2000;

    this.documents = []; // { id, path, title, text, terms, length }
    this.invertedIndex = new Map(); // term -> Map(docId -> count)
    this.indexedAt = null;
  }

  tokenize(text) {
    return text
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
  }

  async index() {
    this.documents = [];
    this.invertedIndex = new Map();

    for (const dir of this.baseDirs) {
      if (!dir) continue;
      try {
        this._walk(dir);
      } catch (error) {
        this.logger.warn(`Could not index "${dir}": ${error.message}`);
      }
    }

    this.indexedAt = new Date().toISOString();
    this.logger.info(
      `Indexed ${this.documents.length} document(s), ${this.invertedIndex.size} unique term(s)`
    );
    return this.stats();
  }

  _walk(dir) {
    if (this.documents.length >= this.maxFiles) return;

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return; // unreadable directory — skip silently
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        this._walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!TEXT_EXTENSIONS.has(ext)) continue;
        this._addFile(fullPath);
      }

      if (this.documents.length >= this.maxFiles) return;
    }
  }

  _addFile(filePath) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > this.maxFileBytes || stat.size === 0) return;

      const raw = fs.readFileSync(filePath, 'utf8');
      const terms = this.tokenize(raw);
      if (terms.length === 0) return;

      const docId = this.documents.length;
      const title = this._deriveTitle(filePath, raw);

      this.documents.push({
        id: docId,
        path: filePath,
        title,
        text: raw,
        length: terms.length,
      });

      const counts = new Map();
      for (const term of terms) {
        counts.set(term, (counts.get(term) || 0) + 1);
      }
      for (const [term, count] of counts) {
        if (!this.invertedIndex.has(term)) {
          this.invertedIndex.set(term, new Map());
        }
        this.invertedIndex.get(term).set(docId, count);
      }
    } catch (error) {
      // Binary or unreadable file — skip.
    }
  }

  _deriveTitle(filePath, raw) {
    const headingMatch = raw.match(/^#\s+(.+)$/m);
    if (headingMatch) return headingMatch[1].trim();
    return path.basename(filePath);
  }

  /**
   * TF-IDF-ish ranked search over the indexed corpus.
   * Returns [{ path, title, score, snippet }].
   */
  search(query, limit = 5) {
    const queryTerms = this.tokenize(query);
    if (queryTerms.length === 0 || this.documents.length === 0) return [];

    const totalDocs = this.documents.length;
    const scores = new Map();

    for (const term of queryTerms) {
      const postings = this.invertedIndex.get(term);
      if (!postings) continue;
      const idf = Math.log(1 + totalDocs / postings.size);
      for (const [docId, count] of postings) {
        const tf = count / this.documents[docId].length;
        scores.set(docId, (scores.get(docId) || 0) + tf * idf);
      }
    }

    return Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([docId, score]) => {
        const doc = this.documents[docId];
        return {
          path: doc.path,
          title: doc.title,
          score: Number(score.toFixed(4)),
          snippet: this._buildSnippet(doc.text, queryTerms),
        };
      });
  }

  _buildSnippet(text, queryTerms, radius = 120) {
    const lower = text.toLowerCase();
    let idx = -1;
    for (const term of queryTerms) {
      idx = lower.indexOf(term);
      if (idx !== -1) break;
    }
    if (idx === -1) idx = 0;

    const start = Math.max(0, idx - radius);
    const end = Math.min(text.length, idx + radius);
    let snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
    if (start > 0) snippet = `…${snippet}`;
    if (end < text.length) snippet = `${snippet}…`;
    return snippet;
  }

  stats() {
    return {
      documents: this.documents.length,
      terms: this.invertedIndex.size,
      directories: this.baseDirs.filter(Boolean),
      indexedAt: this.indexedAt,
    };
  }
}

module.exports = { KnowledgeBase };
