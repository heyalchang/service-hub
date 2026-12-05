import type { Project, Service } from "./registry.js";
import {
  monitorState,
  pendingCheckLabel,
  serviceStateKey,
  type ServiceState,
} from "./monitor.js";

const CATEGORY_ORDER = ["tools", "apps", "infrastructure"];

export interface RenderOptions {
  emptyRegistryPath?: string;
  registryError?: { path: string; reason: string };
  nextCheckAt?: number;
}

export function dashboardStates(
  registryServices: Service[],
  stateMap: Map<string, ServiceState> = monitorState
): ServiceState[] {
  return registryServices.map((service) => {
    const existing = stateMap.get(serviceStateKey(service));
    if (existing) return existing;
    return {
      key: service.key,
      name: service.name,
      port: service.port,
      description: service.description,
      health: service.health,
      url: service.url,
      category: service.category,
      up: false,
      pending: true,
      since: "",
      lastChecked: "",
    };
  });
}

export function escHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// "9:41 PM" in the Mac's own time zone; the hub runs on the machine it reports on.
export function formatClockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDuration(since: string): string {
  const milliseconds = Date.now() - new Date(since).getTime();
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

/** Registry-supplied links are rendered only for http(s); anything else falls back to the default link. */
function httpUrl(value: string | undefined): string | null {
  return value && /^https?:\/\//i.test(value) ? value : null;
}

export function servicePortalUrl(
  service: Pick<ServiceState, "port" | "url">
): string {
  const url = httpUrl(service.url);
  if (url) return url;
  return `http://localhost:${service.port}/`;
}

function projectPortalUrl(project: Project): string | null {
  const url = httpUrl(project.url);
  if (url) return url;
  if (project.port != null) return `http://localhost:${project.port}/`;
  return null;
}

function renderServiceRow(
  service: ServiceState,
  options: RenderOptions = {}
): string {
  const link = servicePortalUrl(service);
  const description = service.description ?? "";
  if (service.pending) {
    const pending = pendingCheckLabel(options.nextCheckAt);
    return `
      <a class="service" href="${escHtml(link)}" target="_blank" rel="noopener">
        <span class="dot pending" title="pending"></span>
        <span class="svc-name">${escHtml(service.name)}</span>
        <span class="port">:${service.port}</span>
        <span class="state-info">${escHtml(pending)}</span>
        ${description ? `<span class="desc">${escHtml(description)}</span>` : ""}
      </a>`;
  }

  const dot = service.up
    ? `<span class="dot up" title="up"></span>`
    : `<span class="dot down" title="down"></span>`;
  const stateLabel = service.up ? "up" : "down";
  return `
      <a class="service" href="${escHtml(link)}" target="_blank" rel="noopener">
        ${dot}
        <span class="svc-name">${escHtml(service.name)}</span>
        <span class="port">:${service.port}</span>
        <span class="state-info">${stateLabel} ${formatDuration(service.since)}</span>
        ${description ? `<span class="desc">${escHtml(description)}</span>` : ""}
      </a>`;
}

function renderProjectRow(project: Project): string {
  const description = project.description ?? "";
  const port = project.port
    ? `<span class="port">:${project.port}</span>`
    : "";
  const tag = project.status
    ? `<span class="status-tag">${escHtml(project.status)}</span>`
    : "";
  const href = projectPortalUrl(project);
  if (href) {
    return `
      <a class="service project-entry" href="${escHtml(href)}" target="_blank" rel="noopener">
        <span class="dot project-dot" title="project"></span>
        <span class="svc-name">${escHtml(project.name)}</span>
        ${port}
        ${tag}
        ${description ? `<span class="desc">${escHtml(description)}</span>` : ""}
      </a>`;
  }
  return `
      <div class="service project-entry">
        <span class="dot project-dot" title="project"></span>
        <span class="project-name">${escHtml(project.name)}</span>
        ${port}
        ${tag}
        ${description ? `<span class="desc">${escHtml(description)}</span>` : ""}
      </div>`;
}

function emptyContent(options: RenderOptions): string {
  if (options.registryError) {
    return `<div class="empty registry-error">
      <strong>registry unavailable</strong><br>
      <code>${escHtml(options.registryError.path)}</code><br>
      ${escHtml(options.registryError.reason)}
    </div>`;
  }
  if (options.emptyRegistryPath) {
    return `<div class="empty">
      registry not found at <code>${escHtml(options.emptyRegistryPath)}</code><br>
      start with <code>service-hub register --id example --name "Example" --path /path/to/app --health /health</code>
    </div>`;
  }
  return `<div class="empty">no services in registry</div>`;
}

export function renderHtml(
  states: ServiceState[],
  projects: Project[],
  notes: string | null,
  showAll = false,
  options: RenderOptions = {},
  notesHeading?: string
): string {
  const servicesByCategory = new Map<string, ServiceState[]>();
  for (const service of states) {
    const category = service.category ?? "other";
    if (!servicesByCategory.has(category)) {
      servicesByCategory.set(category, []);
    }
    servicesByCategory.get(category)!.push(service);
  }
  for (const list of servicesByCategory.values()) {
    list.sort((left, right) => left.name.localeCompare(right.name));
  }

  const visibleProjects = showAll
    ? projects
    : projects.filter((project) => project.port != null || project.url != null);
  const projectsByCategory = new Map<string, Project[]>();
  for (const project of visibleProjects) {
    const category = project.category ?? "other";
    if (!projectsByCategory.has(category)) {
      projectsByCategory.set(category, []);
    }
    projectsByCategory.get(category)!.push(project);
  }
  for (const list of projectsByCategory.values()) {
    list.sort((left, right) => left.name.localeCompare(right.name));
  }

  const allCategories = new Set<string>([
    ...CATEGORY_ORDER,
    ...servicesByCategory.keys(),
    ...projectsByCategory.keys(),
  ]);
  const orderedCategories = [
    ...CATEGORY_ORDER.filter((category) => allCategories.has(category)),
    ...[...allCategories].filter(
      (category) => !CATEGORY_ORDER.includes(category)
    ),
  ];
  const sections = orderedCategories
    .map((category) => {
      const services = servicesByCategory.get(category) ?? [];
      const categoryProjects = projectsByCategory.get(category) ?? [];
      if (services.length === 0 && categoryProjects.length === 0) return "";
      const rows = [
        ...services.map((service) => renderServiceRow(service, options)),
        ...categoryProjects.map((project) => renderProjectRow(project)),
      ].join("\n");
      return `
    <div class="category">
      <h2 class="category-header">${escHtml(category)}</h2>
      ${rows}
    </div>`;
    })
    .filter(Boolean)
    .join("\n");

  const notesSection = notes
    ? `
  <section class="notes">
    <h2>${escHtml(notesHeading ?? "notes")}</h2>
    <pre>${escHtml(notes)}</pre>
  </section>`
    : "";
  const checked = states.find((state) => state.lastChecked)?.lastChecked;
  const lastChecked = checked
    ? `last checked ${formatClockTime(checked)} (${formatDuration(checked)} ago)`
    : "not yet checked";
  const body =
    states.length === 0 && visibleProjects.length === 0
      ? emptyContent(options)
      : sections;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>service hub</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: #0d0d0d;
      --surface: #161616;
      --border: #2a2a2a;
      --text: #d4d4d4;
      --muted: #666;
      --accent: #4a9eff;
      --up: #3fb950;
      --down: #f85149;
      --font: "Berkeley Mono", "Fira Code", "Cascadia Code", ui-monospace, monospace;
    }

    body {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font);
      font-size: 14px;
      line-height: 1.6;
      min-height: 100vh;
      padding: 48px 32px;
    }

    header {
      margin-bottom: 40px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
    }

    header h1 {
      font-size: 18px;
      font-weight: 400;
      letter-spacing: 0.08em;
      color: var(--text);
    }

    header .meta {
      font-size: 11px;
      color: var(--muted);
      margin-top: 4px;
    }

    header .meta a { color: var(--muted); }

    .services {
      display: flex;
      flex-direction: column;
      gap: 24px;
      max-width: 680px;
    }

    .category {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .category-header {
      font-size: 12px;
      font-weight: 400;
      color: var(--muted);
      letter-spacing: 0.1em;
      text-transform: uppercase;
      margin-bottom: 4px;
    }

    .service {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 14px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
      text-decoration: none;
      color: inherit;
    }

    .service:hover { border-color: #3a3a3a; }

    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .dot.up   { background: var(--up); box-shadow: 0 0 6px var(--up); }
    .dot.down { background: var(--down); box-shadow: 0 0 6px var(--down); }
    .dot.pending,
    .dot.project-dot { background: transparent; border: 1px solid var(--border); }

    .status-tag {
      font-size: 10px;
      color: #555;
      border: 1px solid #333;
      border-radius: 3px;
      padding: 1px 6px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }

    .svc-name {
      color: var(--accent);
      font-weight: 500;
    }

    .project-name {
      color: var(--text);
      font-weight: 500;
    }

    .port {
      color: var(--muted);
      font-size: 12px;
    }

    .state-info {
      color: var(--muted);
      font-size: 11px;
    }

    .desc {
      color: var(--muted);
      font-size: 12px;
      margin-left: auto;
      text-align: right;
      max-width: 280px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .empty {
      color: var(--muted);
      font-style: italic;
      padding: 16px 0;
    }

    .empty code { color: var(--text); }
    .registry-error { color: var(--down); font-style: normal; }

    .notes {
      margin-top: 48px;
      max-width: 680px;
      border-top: 1px solid var(--border);
      padding-top: 24px;
    }

    .notes h2 {
      font-size: 12px;
      font-weight: 400;
      color: var(--muted);
      letter-spacing: 0.1em;
      text-transform: uppercase;
      margin-bottom: 16px;
    }

    .notes pre {
      font-family: var(--font);
      font-size: 12px;
      color: var(--text);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 16px;
      white-space: pre-wrap;
      word-break: break-word;
      line-height: 1.7;
    }
  </style>
</head>
<body>
  <header>
    <h1>// service hub</h1>
    <div class="meta">${escHtml(lastChecked)} &mdash; <a href="/api/status">api/status</a> &middot; <a href="/api/selftest">api/selftest</a>${showAll ? ` &middot; <a href="/">default</a>` : ` &middot; <a href="/?show=all">show all</a>`}</div>
  </header>

  <main>
    <div class="services">
      ${body}
    </div>
    ${notesSection}
  </main>
</body>
</html>`;
}
