const ACCOUNT_LIST_HEADER_SELECTOR = ".site-content > .account-list-header";
const LEGACY_LIST_SELECTOR = ".seriesListContainer";
const EMPTY_LIST_TEXT = {
  watchlist: "Anime, die du hinzufügst, erscheinen hier.",
  subscriptions: "Beginne, deine Lieblings-Anime zu verfolgen. Hinzugefügte Titel erscheinen hier."
};

backupList().catch((error) => {
  console.warn("AniWorld List Backup:", error.message);
});

async function backupList() {
  let pageUrl = new URL(window.location.href);
  const listType = detectListType(pageUrl);
  if (!listType) {
    return;
  }

  const deadline = Date.now() + 10_000;
  while (!document.querySelector(`${ACCOUNT_LIST_HEADER_SELECTOR}, ${LEGACY_LIST_SELECTOR}`)) {
    if (Date.now() >= deadline) {
      throw new Error("List layout not recognized.");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  let page = document;
  // Opening a later page still triggers a backup of the entire list.
  if (pageUrl.searchParams.has("page") && pageUrl.searchParams.get("page") !== "1") {
    pageUrl.searchParams.delete("page");
    page = await fetchListPage(pageUrl);
  }

  const entries = new Map();
  while (true) {
    for (const [id, entry] of readEntries(page, pageUrl, listType)) {
      if (!entries.has(id)) {
        entries.set(id, entry);
      }
    }

    const nextUrl = getNextPage(page, pageUrl);
    if (!nextUrl) {
      break;
    }
    pageUrl = nextUrl;
    page = await fetchListPage(pageUrl);
  }

  const sortedEntries = [...entries.values()].sort((left, right) => left.title.localeCompare(right.title, "en-US"));
  await browser.runtime.sendMessage({ type: "save-list", listType, entries: sortedEntries });
}

function detectListType(url) {
  const path = url.pathname.toLowerCase().replace(/\/$/, "");

  if (/^\/account\/watchlist(?:\/(?:asc|desc))?$/.test(path)) {
    return "watchlist";
  }

  if (path === "/account/subscribed") {
    return "subscriptions";
  }

  return null;
}

async function fetchListPage(url) {
  const response = await fetch(url, {
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    throw new Error(`List page request failed (HTTP ${response.status}).`);
  }
  return new DOMParser().parseFromString(await response.text(), "text/html");
}

function readEntries(page, pageUrl, listType) {
  const accountList = page.querySelector(ACCOUNT_LIST_HEADER_SELECTOR)?.parentElement;
  if (accountList) {
    const cards = [...accountList.querySelectorAll(":scope > .row .cover-card")];
    if (!cards.length) {
      const emptyText = accountList.querySelector(":scope > .account-list-header + .text-muted");
      if (getPageNumber(pageUrl) !== 1 || cleanText(emptyText?.textContent) !== EMPTY_LIST_TEXT[listType]) {
        throw new Error("No entries or recognized empty-list message on the list page.");
      }
    }

    return cards.map((card) => {
      const link = card.querySelector(":scope > a.show-cover");
      const title = cleanText(card.querySelector(".show-title")?.textContent) ||
        cleanText(link?.querySelector("img")?.getAttribute("alt"));
      return readEntry(link, title, pageUrl, /^\/anime\/([^/]+)\/?$/);
    });
  }

  const legacyList = page.querySelector(LEGACY_LIST_SELECTOR);
  if (!legacyList) {
    throw new Error("List layout not recognized.");
  }

  const links = [...legacyList.querySelectorAll(':scope > div > a[href^="/anime/stream/"]')];
  if (!links.length && legacyList.querySelector('a[href^="/anime/"]')) {
    throw new Error("Legacy list entries could not be read.");
  }
  return links.map((link) => {
    const title = cleanText(link.querySelector("h1, h2, h3, h4")?.textContent || link.textContent);
    return readEntry(link, title, pageUrl, /^\/anime\/stream\/([^/]+)/);
  });
}

function readEntry(link, title, pageUrl, seriesPath) {
  const href = link?.getAttribute("href");
  const url = href && new URL(href, pageUrl);
  const match = url && seriesPath.exec(url.pathname);
  if (!title || !match || url.origin !== pageUrl.origin) {
    throw new Error("A list entry could not be read.");
  }

  const img = link.querySelector("img");
  const image = img?.getAttribute("data-src") || img?.getAttribute("src");
  return [match[1], {
    title,
    url: url.origin + url.pathname,
    image: image ? new URL(image, pageUrl).href : null
  }];
}

function getNextPage(page, pageUrl) {
  const currentPage = getPageNumber(pageUrl);
  const pagination = page.querySelector(".site-content .pagination");
  const activePage = pagination?.querySelector('[aria-current="page"]');
  if ((pagination || currentPage > 1) && Number(cleanText(activePage?.textContent)) !== currentPage) {
    throw new Error("Unexpected list page number.");
  }

  const next = pagination?.querySelector('a[rel="next"][href]');
  const nextUrl = next && new URL(next.getAttribute("href"), pageUrl);
  if (nextUrl) {
    if (nextUrl.origin !== pageUrl.origin || nextUrl.pathname !== pageUrl.pathname ||
        getPageNumber(nextUrl) !== currentPage + 1 ||
        nextUrl.searchParams.get("order") !== pageUrl.searchParams.get("order")) {
      throw new Error("Unexpected next list page.");
    }
  } else if ([...page.querySelectorAll(".site-content .pagination a[href]")]
    .some((link) => getPageNumber(new URL(link.getAttribute("href"), pageUrl)) > currentPage)) {
    throw new Error("The next list page link is missing.");
  }

  return nextUrl;
}

function getPageNumber(url) {
  return Number(url.searchParams.get("page") || "1");
}

function cleanText(value = "") {
  return value.replace(/\s+/g, " ").trim();
}
