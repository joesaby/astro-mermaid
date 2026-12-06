import { resolve } from 'import-meta-resolve';

/**
 * Helper function to HTML-escape text content
 * This ensures HTML tags in mermaid diagrams are preserved as text
 */
function escapeHtml(text) {
  const htmlEntities = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };
  return text.replace(/[&<>"']/g, char => htmlEntities[char]);
}

/**
 * Sanitize a JSON string for safe embedding inside a <script> tag.
 * Prevents premature script termination via </script> or <!-- sequences.
 */
function sanitizeJsonForScript(jsonStr) {
  return jsonStr
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--');
}

/**
 * Validate that mermaidConfig is a plain object (not an array, null, etc.)
 * and does not contain __proto__ or constructor keys to prevent prototype pollution.
 */
function validateConfig(obj, path = 'mermaidConfig') {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return;
  }
  const dangerous = ['__proto__', 'constructor', 'prototype'];
  // Use getOwnPropertyNames to catch __proto__ which Object.keys skips
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (dangerous.includes(key)) {
      throw new Error(`astro-mermaid: "${key}" is not allowed in ${path}`);
    }
    if (typeof obj[key] === 'object' && obj[key] !== null) {
      validateConfig(obj[key], `${path}.${key}`);
    }
  }
}

/**
 * Remark plugin to transform mermaid code blocks at the markdown level
 */
function remarkMermaidPlugin(options = {}) {
  return async function transformer(tree, file) {
    const { visit } = await import('unist-util-visit');

    let mermaidCount = 0;

    visit(tree, 'code', (node, index, parent) => {
      if (node.lang === 'mermaid') {
        mermaidCount++;

        // Transform to html node with pre.mermaid, escaping HTML content
        const htmlNode = {
          type: 'html',
          value: `<pre class="mermaid">${escapeHtml(node.value)}</pre>`
        };

        // Replace the code node with html node
        if (parent && typeof index === 'number') {
          parent.children[index] = htmlNode;
        }

        if (options.logger) {
          options.logger.info(`Remark transformed mermaid block #${mermaidCount} in ${file.path || 'unknown file'}`);
        }
      }
    });

    if (mermaidCount > 0 && options.logger) {
      options.logger.info(`Remark total mermaid blocks transformed: ${mermaidCount}`);
    }
  };
}

/**
 * Sätteri mdast plugin to transform mermaid code blocks at the markdown level.
 *
 * Astro 7 ships `@astrojs/markdown-satteri` as the default markdown processor,
 * which has its own mdast/hast plugin model instead of remark/rehype. This is
 * the Sätteri equivalent of `remarkMermaidPlugin`: it visits `code` nodes and
 * replaces mermaid blocks with a `<pre class="mermaid">` HTML node. Fixes #71.
 *
 * For Markdown, the visitor returns a plain `{ type: 'html' }` node — NOT
 * Sätteri's `{ rawHtml }` escape hatch. `rawHtml` applies MDX-style brace
 * escaping that corrupts mermaid syntax (e.g. a decision node `B{Decision}`
 * becomes `B{'{'}Decision{'}'}`), whereas an `html` node is emitted verbatim.
 *
 * MDX has no raw HTML node, so for `.mdx` files the visitor returns a JSX
 * `<pre class="mermaid">` element instead. Its content is a string expression
 * rather than a text child, because JSX trims the indentation of text lines,
 * which indentation-based diagrams such as `mindmap` depend on. Fixes #74.
 *
 * @returns {{ name: string, code: Function }} a Sätteri mdast plugin definition
 */
function satteriMermaidPlugin(options = {}) {
  return {
    name: 'astro-mermaid',
    code(node, context) {
      if (node.lang !== 'mermaid') return;

      if (options.logger) {
        const file = context?.fileURL?.pathname || 'unknown file';
        options.logger.info(`Sätteri transformed mermaid block in ${file}`);
      }

      if (context?.fileURL?.pathname?.endsWith('.mdx')) {
        return {
          type: 'mdxJsxFlowElement',
          name: 'pre',
          attributes: [{ type: 'mdxJsxAttribute', name: 'class', value: 'mermaid' }],
          children: [{ type: 'mdxFlowExpression', value: JSON.stringify(node.value) }]
        };
      }

      return {
        type: 'html',
        value: `<pre class="mermaid">${escapeHtml(node.value)}</pre>`
      };
    }
  };
}

/**
 * Escape a string for safe use inside an HTML attribute value.
 */
function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

/**
 * Allowlist of safe HTML tag names that may appear inside mermaid HAST content.
 */
const ALLOWED_TAG_NAMES = new Set([
  'b', 'i', 'u', 'em', 'strong', 'br', 'hr', 'sub', 'sup', 'span', 'div',
  'code', 'pre', 'img', 'a', 'p', 'ul', 'ol', 'li'
]);

/**
 * Helper function to serialize HAST nodes back to HTML text
 * This preserves HTML tags within the mermaid content
 */
function serializeHastChildren(children) {
  let result = '';

  for (const child of children) {
    if (child.type === 'text') {
      result += child.value;
    } else if (child.type === 'element') {
      // Reconstruct the HTML tag — only allow safe tag names
      const tagName = child.tagName;
      if (!ALLOWED_TAG_NAMES.has(tagName)) {
        // Skip disallowed tags, but still serialize their text children
        if (child.children && child.children.length > 0) {
          result += serializeHastChildren(child.children);
        }
        continue;
      }
      const selfClosing = ['br', 'hr', 'img', 'input', 'meta', 'link'].includes(tagName);

      result += `<${tagName}`;

      // Add attributes if any — escape all attribute values
      if (child.properties) {
        for (const [key, value] of Object.entries(child.properties)) {
          if (key !== 'className') {
            result += ` ${key}="${escapeAttribute(value)}"`;
          } else if (Array.isArray(value)) {
            result += ` class="${escapeAttribute(value.join(' '))}"`;
          }
        }
      }

      if (selfClosing) {
        result += '/>';
      } else {
        result += '>';
        if (child.children && child.children.length > 0) {
          result += serializeHastChildren(child.children);
        }
        result += `</${tagName}>`;
      }
    }
  }

  return result;
}

/**
 * Rehype plugin to transform mermaid code blocks
 * Converts ```mermaid code blocks to <pre class="mermaid">
 */
function rehypeMermaidPlugin(options = {}) {
  return async function transformer(tree, file) {
    const { visit } = await import('unist-util-visit');

    let mermaidCount = 0;

    visit(tree, 'element', (node, index, parent) => {
      // Look for <pre><code class="language-mermaid">
      if (
        node.tagName === 'pre' &&
        node.children?.length === 1 &&
        node.children[0].tagName === 'code'
      ) {
        const codeNode = node.children[0];
        const className = codeNode.properties?.className;

        if (Array.isArray(className) && className.includes('language-mermaid')) {
          mermaidCount++;
          // Get the mermaid diagram content, preserving HTML tags
          const diagramContent = serializeHastChildren(codeNode.children || []);

          // Transform to <pre class="mermaid">
          node.properties = {
            ...node.properties,
            className: ['mermaid']
          };

          // Escape HTML to preserve it as text content
          node.children = [{
            type: 'text',
            value: escapeHtml(diagramContent)
          }];

          if (options.logger) {
            options.logger.info(`Rehype transformed mermaid block #${mermaidCount} in ${file.path || 'unknown file'}`);
          }
        }
      }
    });

    if (mermaidCount > 0 && options.logger) {
      options.logger.info(`Rehype total mermaid blocks transformed: ${mermaidCount}`);
    }
  };
}

/** Detect if optional peer dependency `@mermaid-js/layout-elk` is available. */
async function isElkInstalled(logger, consumerRoot) {
  try {
    resolve('@mermaid-js/layout-elk', `${consumerRoot.href}package.json`);
    logger.info('Enabling ELK support');
    return true;
  } catch {
    logger.info('Skipping ELK support');
    return false;
  }
}

/**
 * Astro integration for rendering Mermaid diagrams
 * Supports automatic theme switching and client-side rendering
 *
 * @param {Object} options - Configuration options
 * @param {string} [options.theme='default'] - Default theme ('default', 'dark', 'forest', 'neutral')
 * @param {boolean} [options.autoTheme=true] - Enable automatic theme switching based on data-theme attribute
 * @param {Object} [options.mermaidConfig={}] - Additional mermaid configuration options
 * @param {boolean} [options.enableLog=true] - Enable client-side logging
 * @returns {import('astro').AstroIntegration}
 */
export default function astroMermaid(options = {}) {
  const {
    theme = 'default',
    autoTheme = true,
    mermaidConfig = {},
    iconPacks = [],
    enableLog = true
  } = options;

  // Validate mermaidConfig to prevent prototype pollution
  validateConfig(mermaidConfig);

  return {
    name: 'astro-mermaid',
    hooks: {
      'astro:config:setup': async ({ config, updateConfig, addWatchFile, injectScript, logger, command }) => {
        logger.info('Setting up Mermaid integration');

        // Log existing rehype plugins
        logger.info('Existing rehype plugins:', config.markdown?.rehypePlugins?.length || 0);

        // Always include mermaid.
        const viteOptimizeDepsInclude = ['mermaid'];
        
        // Conditionally include ELK
        const useElk = await isElkInstalled(logger, config.root);
        if (useElk) {
          viteOptimizeDepsInclude.push('@mermaid-js/layout-elk');
        }

        const remarkEntry = [remarkMermaidPlugin, { logger }];
        const rehypeEntry = [rehypeMermaidPlugin, { logger }];
        // Pre-bundling only helps the dev server. Setting it during `astro build`
        // makes Vite start optimizing in Astro's short-lived sync server, which
        // is closed mid-run and prints "The build was canceled" (#91).
        const viteConfig = command === 'dev' ? { optimizeDeps: { include: viteOptimizeDepsInclude } } : {};

        // Newer Astro versions expose the markdown engine on
        // `config.markdown.processor`, and the deprecated top-level
        // `markdown.remarkPlugins` / `markdown.rehypePlugins` arrays no longer
        // run on it. We dispatch on the processor's `name`:
        //   - 'unified' (Astro 6.4+): pass plugins via `unified({...})`. Fixes #62.
        //   - 'satteri' (Astro 7+):   register an mdast plugin via `satteri({...})`. Fixes #71.
        //   - no processor (Astro <6.4): fall back to the still-supported arrays.
        // Branching on `name` (rather than importing both helper packages)
        // matters because Astro 7 does not ship `@astrojs/markdown-remark`, so a
        // blind import there would emit a misleading warning.
        const existingProcessor = config.markdown?.processor;
        let usedProcessor = false;

        if (existingProcessor?.name === 'unified') {
          try {
            const { unified, isUnifiedProcessor } = await import('@astrojs/markdown-remark');
            if (isUnifiedProcessor(existingProcessor)) {
              const existingOptions = existingProcessor.options || {};
              updateConfig({
                markdown: {
                  processor: unified({
                    ...existingOptions,
                    remarkPlugins: [...(existingOptions.remarkPlugins || []), remarkEntry],
                    rehypePlugins: [...(existingOptions.rehypePlugins || []), rehypeEntry]
                  })
                },
                vite: viteConfig
              });
              usedProcessor = true;
            }
          } catch (error) {
            // Dynamic import failed, the unified processor helpers are not
            // exported, or updateConfig rejected the processor — fall through
            // to the legacy plugin arrays below.
            logger.warn(
              `Could not configure the unified markdown processor, falling back ` +
              `to remark/rehype plugin arrays: ${error.message}`
            );
          }
        } else if (existingProcessor?.name === 'satteri') {
          try {
            const { satteri, isSatteriProcessor } = await import('@astrojs/markdown-satteri');
            if (isSatteriProcessor(existingProcessor)) {
              const existingOptions = existingProcessor.options || {};
              updateConfig({
                markdown: {
                  processor: satteri({
                    ...existingOptions,
                    mdastPlugins: [
                      ...(existingOptions.mdastPlugins || []),
                      satteriMermaidPlugin({ logger })
                    ]
                  })
                },
                vite: viteConfig
              });
              usedProcessor = true;
            }
          } catch (error) {
            // Dynamic import failed or updateConfig rejected the processor —
            // fall through to the legacy plugin arrays below.
            logger.warn(
              `Could not configure the Sätteri markdown processor, falling back ` +
              `to remark/rehype plugin arrays: ${error.message}`
            );
          }
        }

        if (!usedProcessor) {
          // Update markdown config to use both remark and rehype plugins
          updateConfig({
            markdown: {
              remarkPlugins: [
                ...(config.markdown?.remarkPlugins || []),
                remarkEntry
              ],
              rehypePlugins: [
                ...(config.markdown?.rehypePlugins || []),
                rehypeEntry
              ]
            },
            vite: viteConfig
          });
        }

        // Validate and serialize icon packs for client-side use.
        // Only the pack name and either inline icon data or a JSON URL string
        // are forwarded to the client — we never serialize arbitrary function
        // bodies.
        const iconPacksConfig = iconPacks.map(pack => {
          if (typeof pack.name !== 'string' || !pack.name) {
            throw new Error('astro-mermaid: each iconPack must have a non-empty "name" string');
          }
          if (pack.icons) {
            // Preferred: inline icon data passed directly (e.g. imported JSON).
            // Plain data, so there are no serialization concerns. Fixes #18.
            return { name: pack.name, icons: pack.icons };
          }
          if (typeof pack.url === 'string') {
            // Explicit URL
            return { name: pack.name, url: pack.url };
          }
          if (typeof pack.loader === 'function') {
            // Legacy: extract URL from loader().toString() if it contains a
            // fetch('...') call, otherwise warn and skip.
            const src = pack.loader.toString();
            const urlMatch = src.match(/fetch\s*\(\s*['"]([^'"]+)['"]\s*\)/);
            if (urlMatch) {
              return { name: pack.name, url: urlMatch[1] };
            }
            logger.warn(
              `astro-mermaid: iconPack "${pack.name}" uses a loader function ` +
              `that could not be safely serialized. Please provide a "url" ` +
              `or "icons" property instead. This pack will be skipped.`
            );
            return null;
          }
          throw new Error(
            `astro-mermaid: iconPack "${pack.name}" must have a "url" string, ` +
            `an "icons" object, or a "loader" function`
          );
        }).filter(Boolean);

        // Inject client-side mermaid script with conditional loading
        const mermaidScriptContent = `
// Logging helpers — controlled by enableLog option
const log = ${enableLog} ? (...args) => console.log('[astro-mermaid]', ...args) : () => {};
const logError = (...args) => console.error('[astro-mermaid]', ...args);

// Check if page has mermaid diagrams
const hasMermaidDiagrams = () => {
  return document.querySelectorAll('pre.mermaid').length > 0;
};

// Shared mermaid initialization function
let mermaidPromise = null;
let mermaidInstance = null;

async function loadMermaid() {
  if (mermaidPromise) return mermaidPromise;

  log('Loading mermaid.js...');

  mermaidPromise = import('mermaid').then(async ({ default: mermaid }) => {
    // Register icon packs if provided — uses safe fetch(url) instead of eval
    const iconPacks = ${sanitizeJsonForScript(JSON.stringify(iconPacksConfig))};
    if (iconPacks && iconPacks.length > 0) {
      log('Registering', iconPacks.length, 'icon packs');
      const packs = iconPacks.map(pack => {
        if (pack.icons) {
          // Inline icon data — register directly, no fetch needed
          return { name: pack.name, icons: pack.icons };
        }
        return {
          name: pack.name,
          loader: () => fetch(pack.url).then(res => res.json())
        };
      });
      await mermaid.registerIconPacks(packs);
    }

    // Register ELK layouts if the optional peer is available at build-time
    ${useElk ? `
const elkModule = await import("@mermaid-js/layout-elk").catch(() => null);
if (elkModule?.default) {
  log('Registering elk layouts');
  mermaid.registerLayoutLoaders(elkModule.default);
}
` : ``}

    mermaidInstance = mermaid;
    return mermaid;
  }).catch(error => {
    logError('Failed to load mermaid:', error);
    mermaidPromise = null;
    throw error;
  });

  return mermaidPromise;
}

// Mermaid configuration
const defaultConfig = ${sanitizeJsonForScript(JSON.stringify({
  startOnLoad: false,
  theme: theme,
  ...mermaidConfig
}))};

// Theme mapping for auto-theme switching
const themeMap = {
  'light': 'default',
  'dark': 'dark'
};

// Initialize all mermaid diagrams
async function initMermaid() {
  log('Initializing mermaid diagrams...');
  const diagrams = document.querySelectorAll('pre.mermaid');

  log('Found', diagrams.length, 'mermaid diagrams');

  if (diagrams.length === 0) {
    return;
  }

  // Load mermaid if not already loaded
  const mermaid = await loadMermaid();

  // Get current theme from multiple sources
  let currentTheme = defaultConfig.theme;

  if (${autoTheme}) {
    // Check both html and body for data-theme attribute
    const htmlTheme = document.documentElement.getAttribute('data-theme');
    const bodyTheme = document.body.getAttribute('data-theme');
    const dataTheme = htmlTheme || bodyTheme;
    currentTheme = themeMap[dataTheme] || defaultConfig.theme;
    log('Using theme:', currentTheme, 'from', htmlTheme ? 'html' : 'body');
  }

  // Configure mermaid with gitGraph support
  mermaid.initialize({
    ...defaultConfig,
    theme: currentTheme,
    gitGraph: {
      mainBranchName: 'main',
      showCommitLabel: true,
      showBranches: true,
      rotateCommitLabel: true
    }
  });

  // Render each diagram
  for (const diagram of diagrams) {
    // Skip if already processed
    if (diagram.hasAttribute('data-processed')) continue;

    // Store original content
    if (!diagram.hasAttribute('data-diagram')) {
      diagram.setAttribute('data-diagram', diagram.textContent || '');
    }

    const diagramDefinition = diagram.getAttribute('data-diagram') || '';
    const id = 'mermaid-' + Math.random().toString(36).slice(2, 11);

    log('Rendering diagram:', id);

    try {
      // Clear any existing error state
      const existingGraph = document.getElementById(id);
      if (existingGraph) {
        existingGraph.remove();
      }

      const { svg } = await mermaid.render(id, diagramDefinition);
      diagram.innerHTML = svg;
      diagram.setAttribute('data-processed', 'true');
      log('Successfully rendered diagram:', id);
    } catch (error) {
      logError('Mermaid rendering error for diagram:', id, error);
      // Build error UI safely — use textContent to prevent XSS via error messages
      const errorDiv = document.createElement('div');
      errorDiv.style.cssText = 'color: red; padding: 1rem; border: 1px solid red; border-radius: 0.5rem;';
      const strong = document.createElement('strong');
      strong.textContent = 'Error rendering diagram:';
      const msg = document.createElement('span');
      msg.textContent = ' ' + (error.message || 'Unknown error');
      errorDiv.appendChild(strong);
      errorDiv.appendChild(msg);
      diagram.textContent = '';
      diagram.appendChild(errorDiv);
      diagram.setAttribute('data-processed', 'true');
    }
  }
}

// Initialize on first load if there are diagrams
if (hasMermaidDiagrams()) {
  log('Mermaid diagrams detected on initial load');
  initMermaid();
} else {
  log('No mermaid diagrams found on initial load');
}

// Re-render on theme change if auto-theme is enabled
if (${autoTheme}) {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'attributes' && mutation.attributeName === 'data-theme') {
        // Reset processed state and re-render
        document.querySelectorAll('pre.mermaid[data-processed]').forEach(diagram => {
          diagram.removeAttribute('data-processed');
        });
        initMermaid();
      }
    }
  });

  // Observe both html and body for data-theme changes
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-theme']
  });
}

// Handle view transitions (for Astro View Transitions API)
// This is registered ALWAYS, not just when initial page has diagrams
document.addEventListener('astro:after-swap', () => {
  log('View transition detected');
  // Check if new page has diagrams
  if (hasMermaidDiagrams()) {
    initMermaid();
  }
});
`;

        injectScript('page', mermaidScriptContent);

        // Add CSS to the page with layout shift prevention
        injectScript('page', `
          // Add CSS for mermaid diagrams
          const style = document.createElement('style');
          style.textContent = \`
            /* Prevent layout shifts by setting minimum height */
            pre.mermaid {
              display: flex;
              justify-content: center;
              align-items: center;
              margin: 2rem 0;
              padding: 1rem;
              background-color: transparent;
              border: none;
              overflow: auto;
              min-height: 200px; /* Prevent layout shift */
              position: relative;
            }
            
            /* Loading state with skeleton loader */
            pre.mermaid:not([data-processed]) {
              background: linear-gradient(90deg, #f0f0f0 25%, #e0e0e0 50%, #f0f0f0 75%);
              background-size: 200% 100%;
              animation: shimmer 1.5s infinite;
            }
            
            /* Dark mode skeleton loader */
            [data-theme="dark"] pre.mermaid:not([data-processed]) {
              background: linear-gradient(90deg, #2a2a2a 25%, #3a3a3a 50%, #2a2a2a 75%);
              background-size: 200% 100%;
            }
            
            @keyframes shimmer {
              0% {
                background-position: -200% 0;
              }
              100% {
                background-position: 200% 0;
              }
            }
            
            /* Show processed diagrams with smooth transition */
            pre.mermaid[data-processed] {
              animation: none;
              background: transparent;
              min-height: auto; /* Allow natural height after render */
            }
            
            /* Ensure responsive sizing for mermaid SVGs */
            pre.mermaid svg {
              max-width: 100%;
              height: auto;
            }
            
            /* Optional: Add subtle background for better visibility */
            @media (prefers-color-scheme: dark) {
              pre.mermaid[data-processed] {
                background-color: rgba(255, 255, 255, 0.02);
                border-radius: 0.5rem;
              }
            }
            
            @media (prefers-color-scheme: light) {
              pre.mermaid[data-processed] {
                background-color: rgba(0, 0, 0, 0.02);
                border-radius: 0.5rem;
              }
            }
            
            /* Respect user's color scheme preference */
            [data-theme="dark"] pre.mermaid[data-processed] {
              background-color: rgba(255, 255, 255, 0.02);
              border-radius: 0.5rem;
            }
            
            [data-theme="light"] pre.mermaid[data-processed] {
              background-color: rgba(0, 0, 0, 0.02);
              border-radius: 0.5rem;
            }
          \`;
          document.head.appendChild(style);
        `);
      }
    }
  };
}
