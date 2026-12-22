<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fetchTrackingEnabled } from '#lib/orders/features.js';
  import { formatTicket } from '#lib/tickets/format.js';
  import { cleanCustomerName } from '#lib/tickets/ticket.js';
  import {
    maxPlates,
    maxQuantity,
    totalTacos,
    draftTacos,
    draftTacosByProtein,
    orderByMenu,
    addTaco,
    lineKey,
    lineName,
    toppings,
    toppingNote,
    sortToppings,
    changeLineQuantity,
    changeLineToppings,
    splitLineToppings,
    plateToppingState,
    togglePlateTopping,
    setPlateToppings,
    removeLine as removeDraftLine,
    commitLine,
    addPlate as addDraftPlate,
    selectPlate as selectDraftPlate,
    removePlate as removeDraftPlate,
    togglePlateSide,
    draftTicket,
    hasPendingLine,
    prepareDraftForPrint,
    type OrderDraft,
    type Plate,
  } from '#lib/tickets/order.js';
  import { fetchTally } from '#lib/orders/tally-client.js';
  import type { ProteinCount, Tally } from '#lib/orders/tally.js';
  import {
    menuNames,
    onMenu,
    type ChoiceCategory,
    type Menu,
  } from '#lib/tickets/menu.js';
  import { fetchMenu } from '#lib/menu/client.js';
  import { holdUpdates } from '#lib/app-update.js';
  import AccessMenu from '#lib/auth/AccessMenu.svelte';
  import { sessionExpiry } from '#lib/auth/session-context.js';
  import { PrintSession, type SessionState } from '#lib/printing/session.js';
  import { DatabaseTicketStore } from '#lib/storage/ticket-store.js';
  import {
    LinuxCupsPrinter,
    linuxPrinterStatus,
    type LinuxPrinterStatus,
  } from '#lib/printing/adapters/linux-cups.js';

  const expiresAt = sessionExpiry();
  let trackingEnabled = $state(false);
  let mounted = false;
  let store: DatabaseTicketStore | undefined;
  let featuresCheck: Promise<void> | undefined;
  let featuresController: AbortController | undefined;
  let toolsOpen = $state(false);
  let toast = $state<{
    title: string;
    detail: string;
    error: boolean;
    canReprint: boolean;
  }>();
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let viewState = $state<SessionState>({ phase: 'loading', attempts: [] });
  let session: PrintSession;
  let sending = $state(false);
  let checkingPrinter = $state(false);
  let printerProbeInflight = false;
  let printerStatus = $state<LinuxPrinterStatus>({
    ready: false,
    message: 'Checking the server’s printer…',
  });
  const printerIssueTitle = $derived.by(() => {
    const hw = printerStatus.hardware;
    if (hw?.coverOpen) return 'Printer cover is open';
    if (hw?.paperOut) return 'Printer is out of paper';
    if (hw?.error) return 'Printer error';
    if (hw && !hw.online) return 'Printer is offline';
    return 'Printer unavailable';
  });
  let outputConfirmed = $state(false);
  /** Asked for at print time only; it clears after every accepted print. */
  let customerCopy = $state(false);
  let formError = $state('');
  let online = $state(true);
  let healthRunning = $state(false);
  let connectionCheck: (() => Promise<void>) | undefined;
  let offlineStatus = $state('Checking offline availability…');
  let previewTimestamp = $state(new Date().toISOString());
  let menu = $state<Menu>();
  let menuRequest = 0;
  const printer = new LinuxCupsPrinter();
  const draft = $derived(viewState.draft);
  const last = $derived(viewState.attempts.at(-1));
  const lastPdf = $derived(
    [...viewState.attempts]
      .reverse()
      .find(
        (attempt) =>
          attempt.mode === 'linux-cups' &&
          attempt.result?.status === 'accepted' &&
          attempt.result.simulated,
      ),
  );
  const working = $derived(
    sending || ['saving', 'printing', 'handoff'].includes(viewState.phase),
  );
  // A send or unacknowledged outcome must never be interrupted by an update reload.
  $effect(() => {
    if (
      working ||
      viewState.savingDraft ||
      needsConfirmation ||
      viewState.phase === 'loading' ||
      viewState.phase === 'blocked'
    )
      return holdUpdates();
  });
  const editable = $derived(
    viewState.phase === 'ready' &&
      !working &&
      !!draft &&
      !draft.submittedTicketId,
  );
  const unfinished = $derived(!!draft && hasPendingLine(draft));
  const needsConfirmation = $derived(
    last?.result?.status === 'outcome-unknown',
  );
  const prepared = $derived.by(() => {
    if (!draft || draft.submittedTicketId) return undefined;
    try {
      return prepareDraftForPrint(draft);
    } catch {
      return undefined;
    }
  });
  const printProblem = $derived.by(() => {
    if (!draft || draft.submittedTicketId) return '';
    try {
      prepareDraftForPrint(draft);
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  });
  const canSend = $derived(
    viewState.phase === 'ready' &&
      !working &&
      !checkingPrinter &&
      printerStatus.ready &&
      (!needsConfirmation || outputConfirmed),
  );
  const draftPreview = $derived.by(() => {
    if (!prepared) return undefined;
    try {
      return draftTicket(
        prepared,
        'Draft preview',
        previewTimestamp,
        prepared.reference ?? '0001',
      );
    } catch {
      return undefined;
    }
  });
  const preview = $derived(
    draftPreview
      ? formatTicket(draftPreview).map((line) =>
          !prepared?.reference && line.role === 'reference'
            ? { ...line, text: 'ORDER — Assigned when printed' }
            : !prepared?.reference &&
                !prepared?.name.trim() &&
                line.role === 'name'
              ? { ...line, text: 'Assigned when printed' }
              : line,
        )
      : [],
  );
  const lastPreview = $derived(
    viewState.ticket
      ? formatTicket(viewState.ticket, last?.reprint ?? false)
      : [],
  );
  const tacoCount = $derived(prepared ? totalTacos(prepared.plates) : 0);
  const plates = $derived(draft?.plates ?? []);
  const multiPlate = $derived(plates.length > 1);
  const activePlate = $derived(draft?.plates[draft.activePlate]);
  const lineCount = $derived(plates.reduce((n, p) => n + p.lines.length, 0));
  const hasLines = $derived(lineCount > 0);
  const orderTacos = $derived(draft ? draftTacos(draft) : 0);
  const orderPlates = $derived(
    plates.filter(
      (plate, index) =>
        plate.lines.length ||
        (index === draft?.activePlate &&
          draft.editing === undefined &&
          !!draft.editor.protein),
    ).length,
  );

  /**
   * Below 760 px the order list follows the protein buttons. It moves in the
   * DOM, not with CSS, so reading and focus order match what is on screen.
   */
  let narrow = $state(false);
  $effect(() => {
    const wide = matchMedia('(min-width: 760px)');
    const update = () => (narrow = !wide.matches);
    update();
    wide.addEventListener('change', update);
    return () => wide.removeEventListener('change', update);
  });
  const full = $derived(lineCount >= 30);
  /** Tacos per protein on the active plate, shown on the protein buttons. */
  const activeCounts = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const line of activePlate?.lines ?? [])
      counts.set(line.protein, (counts.get(line.protein) ?? 0) + line.quantity);
    return counts;
  });
  /**
   * The taco line or whole-plate toppings drawer currently expanded in This order.
   * At most one drawer expands at a time; tapping a protein collapses it.
   */
  let expandedTarget = $state<
    | { kind: 'line'; plate: number; key: string }
    | { kind: 'plate'; plate: number }
  >();
  /** When true and the expanded line has multiple tacos, the next topping edit splits 1 off. */
  let splitOne = $state(false);
  /** The active plate's standard (all-toppings) line that a protein tap adds to, if any. */
  const tapTarget = (protein: string) =>
    activePlate?.lines.find((line) => lineKey(line) === lineKey({ protein }));
  const isLineExpanded = (plate: number, line: Plate['lines'][number]) =>
    !!draft &&
    !draft.submittedTicketId &&
    expandedTarget?.kind === 'line' &&
    expandedTarget.plate === plate &&
    expandedTarget.key === lineKey(line);
  const isPlateExpanded = (plate: number) =>
    !!draft &&
    !draft.submittedTicketId &&
    expandedTarget?.kind === 'plate' &&
    expandedTarget.plate === plate &&
    (draft.plates[plate]?.lines.length ?? 0) > 0;
  function plateSummary(plate: Plate) {
    const anyWithout = plate.lines.some(
      (line) => (line.without?.length ?? 0) > 0,
    );
    const allPlain =
      plate.lines.length > 0 &&
      plate.lines.every((line) =>
        toppings.every((name) => line.without?.includes(name)),
      );
    if (!anyWithout) {
      return {
        anyWithout: false,
        allPlain: false,
        hasChanges: false,
        label: 'Plate toppings',
      };
    }
    const firstNote = toppingNote(plate.lines[0].without);
    const uniform = plate.lines.every(
      (line) => toppingNote(line.without) === firstNote,
    );
    return {
      anyWithout: true,
      allPlain,
      hasChanges: true,
      label: uniform ? `Plate: ${firstNote}` : 'Plate: Mixed',
    };
  }
  function togglePlateEditor(plate: number) {
    if (!draft || !editable || !draft.plates[plate]?.lines.length) return;
    if (expandedTarget?.kind === 'plate' && expandedTarget.plate === plate) {
      expandedTarget = undefined;
    } else {
      expandedTarget = { kind: 'plate', plate };
    }
    splitOne = false;
  }
  function applyPlateTopping(plate: number, topping: string) {
    applyChange((d) => togglePlateTopping(d, plate, topping));
  }
  function applyAllPlateToppings(plate: number, without: readonly string[]) {
    applyChange((d) => setPlateToppings(d, plate, without));
  }
  function toggleLineEditor(plate: number, line: number) {
    if (!draft || !editable) return;
    const target = draft.plates[plate]?.lines[line];
    if (!target) return;
    const key = lineKey(target);
    if (
      expandedTarget?.kind === 'line' &&
      expandedTarget.plate === plate &&
      expandedTarget.key === key
    ) {
      expandedTarget = undefined;
    } else {
      expandedTarget = { kind: 'line', plate, key };
    }
    splitOne = false;
  }
  function setLineToppings(
    plate: number,
    index: number,
    line: Plate['lines'][number],
    nextWithout: readonly string[],
  ) {
    const without = sortToppings(nextWithout);
    const splitting = splitOne && line.quantity > 1;
    const ok = applyChange((d) =>
      splitting
        ? splitLineToppings(d, plate, index, without)
        : changeLineToppings(d, plate, index, without),
    );
    if (ok) {
      expandedTarget = {
        kind: 'line',
        plate,
        key: lineKey({ protein: line.protein, without }),
      };
      splitOne = false;
    }
  }
  function toggleLineTopping(
    plate: number,
    index: number,
    line: Plate['lines'][number],
    topping: string,
  ) {
    const current = line.without ?? [];
    setLineToppings(
      plate,
      index,
      line,
      current.includes(topping)
        ? current.filter((name) => name !== topping)
        : [...current, topping],
    );
  }
  function stepLine(plate: number, line: number, amount: number) {
    if (!draft) return;
    const target = draft.plates[plate]?.lines[line];
    if (!target) return;
    if (applyChange((d) => changeLineQuantity(d, plate, line, amount))) {
      if (target.quantity + amount <= 1) splitOne = false;
    }
  }
  const canAddPlate = $derived(
    editable &&
      plates.length < maxPlates &&
      (!!activePlate?.lines.length || !!draft?.editor.protein),
  );
  const fallbackName = $derived(
    draft?.submittedTicketId && draft.reference
      ? `Order #${draft.reference}`
      : 'Assigned when printed',
  );
  const recoveryNeeded = $derived(
    !!viewState.notice ||
      !!formError ||
      (!!last?.result && last.result.status !== 'accepted'),
  );
  const problem = $derived(
    draft && !draft.submittedTicketId && !working
      ? unfinished || hasLines
        ? printProblem || (full ? '30 taco lines is the most per order.' : '')
        : ''
      : '',
  );
  /** Current menu names, then any still selected that were taken off the menu. */
  function choices(category: ChoiceCategory, selected: readonly string[]) {
    if (!menu) return [];
    return [
      ...menuNames(menu, category).map((name) => ({ name, offMenu: false })),
      ...selected
        .filter((name) => !onMenu(menu!, category, name))
        .map((name) => ({ name, offMenu: true })),
    ];
  }
  const proteinChoices = $derived(choices('protein', [...activeCounts.keys()]));
  const sideChoices = $derived(choices('side', activePlate?.sides ?? []));
  const menuMissing = (category: string) =>
    menu
      ? `No ${category} on the menu. Add some from the admin page.`
      : 'Loading the menu…';
  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? '' : 's'}`;
  const sidesText = (plate: Plate) => plate.sides.join(' + ') || 'No sides';

  // Taco tally: totals first, the per-protein breakdown on request.
  let today = $state<Tally>();
  let tallyOpen = $state<'order' | 'today'>();
  let tallyRequest = 0;
  /** Menu order first, then names no longer on the menu, largest first. */
  function inMenuOrder(counts: readonly ProteinCount[]) {
    const names = menu ? menuNames(menu, 'protein') : [];
    const rank = (name: string) => {
      const index = names.indexOf(name);
      return index < 0 ? names.length : index;
    };
    return [...counts].sort(
      (a, b) => rank(a.protein) - rank(b.protein) || b.count - a.count,
    );
  }
  const tallyCounts = $derived(
    tallyOpen === 'today'
      ? inMenuOrder(today?.byProtein ?? [])
      : inMenuOrder(draft ? draftTacosByProtein(draft) : []),
  );
  /** The station tally never blocks ordering; a failed read just shows a dash. */
  async function refreshTally() {
    const request = ++tallyRequest;
    try {
      const next = await fetchTally();
      if (request === tallyRequest) today = next;
    } catch {
      if (request === tallyRequest) today = undefined;
    }
  }
  function toggleTally(which: 'order' | 'today') {
    tallyOpen = tallyOpen === which ? undefined : which;
    if (tallyOpen === 'today') void refreshTally();
  }

  onMount(() => {
    const updateOnline = () => {
      online = navigator.onLine;
      if (!online && mounted) session?.block();
      else void connectionCheck?.();
    };
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    let cancelled = false;
    mounted = true;
    store = new DatabaseTicketStore();
    session = new PrintSession(store, (next) => {
      viewState = next;
    });
    void session.initialize();
    connectionCheck = async () => {
      if (cancelled || healthRunning || working) return;
      const recovering = viewState.phase === 'blocked' && !viewState.conflict;
      if (viewState.phase !== 'ready' && !recovering) return;
      healthRunning = true;
      try {
        const health = await store!.check();
        if (!cancelled && typeof health.trackingEnabled === 'boolean')
          trackingEnabled = health.trackingEnabled;
        if (!cancelled && (!menu || health.menuRevision !== menu.revision))
          await refreshMenu();
        if (recovering && !cancelled) {
          await session.recover();
          if (!cancelled && viewState.phase === 'ready') void checkPrinter();
        }
      } catch {
        if (!cancelled && !recovering) session.block();
      } finally {
        healthRunning = false;
      }
    };
    // Throttled background ticks during device sleep must not block the station.
    const healthTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void connectionCheck?.();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void connectionCheck?.();
    };
    const onShow = () => void connectionCheck?.();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onShow);
    void checkPrinter();
    void refreshTally();
    const tallyTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshTally();
    }, 10000);
    // Network ESC/POS printers report live cover/paper sensors; poll gently without flickering Print.
    const printerTimer = setInterval(() => {
      if (
        document.visibilityState !== 'hidden' &&
        viewState.phase === 'ready' &&
        !working &&
        (printerStatus.mode === 'escpos' || !printerStatus.ready)
      )
        void checkPrinter({ silent: true, fresh: false });
    }, 20000);
    // A failed first read is retried by the connection check, which blocks when it fails too.
    void refreshMenu().catch(() => void connectionCheck?.());
    const checkCache = async () => {
      try {
        const names = await caches.keys();
        if (!cancelled)
          offlineStatus = names.some((name) => name.startsWith('order-pad-'))
            ? 'App assets cached · app host and database connection required'
            : 'App assets not cached yet';
      } catch {
        if (!cancelled)
          offlineStatus = 'Offline cache unavailable in this browser';
      }
    };
    void checkCache();
    if ('serviceWorker' in navigator)
      void navigator.serviceWorker.ready.then(checkCache);
    return () => {
      cancelled = true;
      mounted = false;
      featuresController?.abort();
      clearTimeout(toastTimer);
      clearInterval(healthTimer);
      clearInterval(tallyTimer);
      clearInterval(printerTimer);
      connectionCheck = undefined;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  });

  function configureTracking(): Promise<void> {
    if (featuresCheck) return featuresCheck;
    if (!store || !mounted) return Promise.resolve();
    featuresController = new AbortController();
    featuresCheck = (async () => {
      try {
        const enabled = await fetchTrackingEnabled(featuresController!.signal);
        if (!mounted) return;
        trackingEnabled = enabled;
      } catch {
        // Optional tracking configuration must never block ordinary printing.
      } finally {
        featuresCheck = undefined;
      }
    })();
    return featuresCheck;
  }

  async function checkPrinter(
    options: { silent?: boolean; fresh?: boolean } = {},
  ) {
    if (working || printerProbeInflight) return;
    const silent = options.silent === true;
    printerProbeInflight = true;
    if (!silent) {
      checkingPrinter = true;
      void configureTracking();
      printerStatus = {
        ...printerStatus,
        message: 'Checking the server’s printer…',
      };
    }
    try {
      const next = await linuxPrinterStatus({
        fresh: options.fresh ?? !silent,
      });
      if (mounted) printerStatus = next;
    } finally {
      printerProbeInflight = false;
      if (!silent) checkingPrinter = false;
    }
  }

  function dismissToast() {
    clearTimeout(toastTimer);
    toast = undefined;
  }

  function showToast(
    title: string,
    detail: string,
    error = false,
    canReprint = false,
  ) {
    dismissToast();
    toast = { title, detail, error, canReprint };
    if (!error) toastTimer = setTimeout(dismissToast, 6000);
  }

  async function reviewPrint() {
    await tick();
    document.getElementById('print-recovery')?.focus();
    document
      .getElementById('print-recovery')
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function toggleTools() {
    toolsOpen = !toolsOpen;
    if (toolsOpen) void checkPrinter();
  }

  function changeName(input: HTMLInputElement) {
    if (!draft) return;
    const [first = '', ...rest] = Array.from(
      input.value.replace(/[\p{Cc}\u2028\u2029]/gu, ''),
    ).slice(0, 80);
    const name = cleanCustomerName(
      first.toLocaleUpperCase() + rest.join(''),
      false,
    );
    if (input.value !== name) {
      // Keep the caret where it was when only a letter's case changed.
      const { selectionStart, selectionEnd } = input;
      const sameLength = name.length === input.value.length;
      input.value = name;
      if (sameLength) input.setSelectionRange(selectionStart, selectionEnd);
    }
    changeDraft({ ...draft, name });
  }

  function changeDraft(next: OrderDraft) {
    if (!editable) return;
    formError = '';
    try {
      session.updateDraft(next);
    } catch (error) {
      formError = (error as Error).message;
    }
  }

  /** Only the newest request wins, so a slow reply never replaces a newer menu. */
  async function refreshMenu() {
    const request = ++menuRequest;
    const next = await fetchMenu();
    if (request === menuRequest) menu = next;
  }

  /** Every saved change keeps plates in menu order, as the ticket prints them. */
  function applyChange(change: (draft: OrderDraft) => OrderDraft): boolean {
    if (!draft || !editable) return false;
    try {
      const next = change(draft);
      changeDraft(menu ? orderByMenu(next, menu) : next);
      return true;
    } catch (error) {
      formError = (error as Error).message;
      return false;
    }
  }

  /** Each protein tap adds a standard taco and closes any open inline toppings drawer. */
  function tapProtein(protein: string) {
    if (!draft) return;
    if (applyChange((d) => addTaco(d, protein))) {
      expandedTarget = undefined;
      splitOne = false;
    }
  }

  let confirmingPlate = $state<number>();
  function removePlate(index: number) {
    if (!draft) return;
    if (draft.plates[index].lines.length && confirmingPlate !== index) {
      confirmingPlate = index;
      return;
    }
    confirmingPlate = undefined;
    if (applyChange((d) => removeDraftPlate(d, index))) {
      expandedTarget = undefined;
      splitOne = false;
    }
  }

  async function print(reprint: boolean) {
    if (
      !canSend ||
      (!reprint && (!editable || !prepared)) ||
      (reprint && !viewState.attempts.length)
    )
      return;
    // A complete new line joins its plate in menu order, like every added line.
    if (!reprint && draft && !draft.editing && draft.editor.protein)
      applyChange(commitLine);
    const confirmed = outputConfirmed;
    outputConfirmed = false;
    formError = '';
    sending = true;
    dismissToast();
    const previousAttempt = last?.id;
    const previousDraft = draft;
    try {
      if (reprint) await session.print(printer, true, confirmed, customerCopy);
      else await session.submit(printer, confirmed, customerCopy);
      const completed = viewState.attempts.at(-1);
      const ticket = viewState.ticket;
      if (viewState.notice) {
        showToast('Printing needs attention', viewState.notice, true);
      } else if (
        completed?.id !== previousAttempt &&
        completed?.result &&
        ticket
      ) {
        if (completed.result.status === 'accepted') {
          previewTimestamp = new Date().toISOString();
          expandedTarget = undefined;
          splitOne = false;
          customerCopy = false;
          void refreshTally();
          if (completed.mode === 'linux-cups' && completed.result.simulated)
            void downloadReceipt(
              completed.id,
              `order-${ticket.reference}${reprint ? '-reprint' : ''}.pdf`,
            );
          if (
            previousDraft !== viewState.draft &&
            !viewState.draft?.submittedTicketId
          ) {
            await tick();
            resetScroll();
          }
          showToast(
            (completed.result.simulated
              ? `${reprint ? 'Reprint' : 'Order'} #${ticket.reference} saved as PDF`
              : reprint
                ? `Reprint of #${ticket.reference} sent`
                : `Order #${ticket.reference} sent to the printer`) +
              (completed.customerCopy ? ' with a customer copy' : ''),
            completed.result.simulated
              ? completed.result.message
              : reprint
                ? 'Marked REPRINT on the ticket'
                : `${ticket.customerName ? `${ticket.customerName} · ` : ''}${plural(totalTacos(ticket.plates), 'taco')}${
                    ticket.plates.length > 1
                      ? ` · ${plural(ticket.plates.length, 'plate')}`
                      : ''
                  }`,
            false,
            !reprint,
          );
        } else {
          showToast(
            completed.result.status === 'failed'
              ? 'Order submission failed'
              : 'Outcome unknown',
            completed.result.message,
            true,
          );
        }
      }
    } catch (error) {
      formError = (error as Error).message;
      showToast('Printing needs attention', formError, true);
    } finally {
      sending = false;
      if (printerStatus.mode === 'escpos')
        void checkPrinter({ silent: true, fresh: true });
    }
  }

  /** PDF mode: hands the browser a copy of the PDF the service just saved. */
  async function downloadReceipt(attemptId: string, filename: string) {
    try {
      const response = await fetch(`/api/receipts/${attemptId}.pdf`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      // The copy is a convenience: the PDF stays on the server under View PDF.
    }
  }

  function attemptChannelLabel(attempt: SessionState['attempts'][number]) {
    if (attempt.mode !== 'linux-cups')
      return `Previous ${attempt.mode} attempt`;
    if (attempt.result?.simulated) return 'Server PDF';
    const message = attempt.result?.message ?? '';
    if (/\bnetwork printer\b/i.test(message)) return 'Server network';
    if (/\bCUPS\b/.test(message)) return 'Server USB';
    return printerStatus.mode === 'escpos' ? 'Server network' : 'Server USB';
  }

  function resetScroll() {
    for (const panel of document.querySelectorAll(
      '.builder-content, .order-panel, .editor-pane',
    ))
      panel.scrollTo({ top: 0 });
  }

  async function startNewOrder() {
    if (
      working ||
      viewState.phase !== 'ready' ||
      (needsConfirmation && !outputConfirmed)
    )
      return;
    await session.newOrder(outputConfirmed);
    expandedTarget = undefined;
    splitOne = false;
    customerCopy = false;
    dismissToast();
    // Preserve acknowledgment while the latest saved result is still unknown.
    formError = '';
    previewTimestamp = new Date().toISOString();
    await tick();
    resetScroll();
  }
</script>

<svelte:head>
  <title>Order Pad · Build an order</title>
  <meta
    name="description"
    content="Build taco orders and print preparation tickets."
  />
</svelte:head>

{#snippet icon(kind: 'print' | 'trash' | 'check' | 'close')}
  <svg
    aria-hidden="true"
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    {#if kind === 'print'}<path
        d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z"
      />
    {:else if kind === 'trash'}<path
        d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"
      />
    {:else if kind === 'check'}<path d="M20 6 9 17l-5-5" />
    {:else}<path d="M18 6 6 18M6 6l12 12" />{/if}
  </svg>
{/snippet}

{#snippet receipt(lines: ReturnType<typeof formatTicket>)}
  <div class="paper">
    {#each lines as line, index (index)}
      <div
        class:heading={line.role === 'heading'}
        class:reference={line.role === 'reference'}
        class:reprint={line.role === 'reprint'}
        class:end={line.role === 'end'}
      >
        {line.text || '\u00a0'}
      </div>
    {/each}
  </div>
{/snippet}

<div class="builder-app">
  <header class="builder-header">
    <img
      class="brand-logo"
      src="/logo-white.png"
      alt="Madres Taco Shop"
      width="117"
      height="40"
    />
    <div class="header-end">
      <div class="header-order">
        <span
          >{draft?.reference ? `Order #${draft.reference}` : 'New order'}</span
        >
        <button
          class="icon-button"
          aria-label="Reprint last order"
          title="Reprint last order"
          onclick={() => print(true)}
          disabled={!canSend || !viewState.ticket || !viewState.attempts.length}
          >{@render icon('print')}</button
        >
      </div>
      {#if expiresAt()}<AccessMenu expiresAt={expiresAt()!} />{/if}
    </div>
  </header>

  <section class="tally-bar" aria-label="Taco tally">
    <button
      class="tally-total"
      aria-expanded={tallyOpen === 'order'}
      aria-controls="tally-breakdown"
      onclick={() => toggleTally('order')}
    >
      <span class="tally-label">This order</span>
      <span
        class="tally-figure"
        aria-live="polite"
        aria-label="Tacos in this order"
        ><strong class="tally-number">{orderTacos}</strong>
        <span class="tally-unit"
          >{orderTacos === 1 ? 'taco' : 'tacos'}{orderPlates > 1
            ? ` · ${orderPlates} plates`
            : ''}</span
        ></span
      >
    </button>
    <button
      class="tally-total today"
      aria-expanded={tallyOpen === 'today'}
      aria-controls="tally-breakdown"
      onclick={() => toggleTally('today')}
    >
      <span class="tally-label">Today</span>
      <span class="tally-figure" aria-label="Tacos sent today"
        ><strong class="tally-number">{today ? today.tacos : '—'}</strong>
        <span class="tally-unit">sent</span></span
      >
    </button>
    {#if tallyOpen}
      <div
        id="tally-breakdown"
        class="tally-breakdown"
        role="region"
        aria-label={tallyOpen === 'order'
          ? 'This order by protein'
          : 'Today by protein'}
      >
        {#each tallyCounts as { protein, count } (protein)}<span
            class="tally-chip"><strong>{count}</strong> {protein}</span
          >{:else}<span class="tally-empty"
            >{tallyOpen === 'today' && !today
              ? 'Today’s tally is unavailable right now.'
              : 'No tacos yet.'}</span
          >{/each}
      </div>
    {/if}
  </section>

  {#if toast}
    <div
      class="print-toast"
      class:error={toast.error}
      role={toast.error ? 'alert' : 'status'}
      aria-live={toast.error ? 'assertive' : 'polite'}
      aria-label="Print notification"
    >
      <span class="toast-icon"
        >{#if toast.error}<span aria-hidden="true">!</span>{:else}{@render icon(
            'check',
          )}{/if}</span
      >
      <div class="toast-copy">
        <strong>{toast.title}</strong><span>{toast.detail}</span>
      </div>
      {#if toast.error}<button class="toast-action" onclick={reviewPrint}
          >Review print</button
        >
      {:else if toast.canReprint}<button
          class="toast-action"
          onclick={() => print(true)}
          disabled={!canSend}>Reprint</button
        >{/if}
      <button class="icon-button" aria-label="Dismiss" onclick={dismissToast}
        >{@render icon('close')}</button
      >
    </div>
  {/if}

  {#snippet orderList(current: OrderDraft)}
    {#if (hasLines || multiPlate) && !current.submittedTicketId}
      <section class="saved-section" aria-labelledby="saved-title">
        <div class="section-label">
          <h2 id="saved-title">Tacos on this order</h2>
          <span>{lineCount} of 30 lines</span>
        </div>
        {#each plates as plate, p (p)}
          {@const plateExpanded = isPlateExpanded(p)}
          {@const platePanelId = `plate-toppings-${p}`}
          {@const summary = plateSummary(plate)}
          <div
            class="plate-group"
            class:active={multiPlate && p === current.activePlate}
          >
            {#if multiPlate}
              <div class="plate-heading">
                <h3>Plate {p + 1}</h3>
                <span>{sidesText(plate)}</span>
                <button
                  class="remove-line"
                  aria-label={`Remove plate ${p + 1}`}
                  disabled={!editable}
                  onclick={() => removePlate(p)}>{@render icon('trash')}</button
                >
              </div>
              {#if confirmingPlate === p}
                <div class="plate-confirm" role="alert">
                  <span
                    >Remove plate {p + 1} and its {plural(
                      totalTacos([plate]),
                      'taco',
                    )}?</span
                  >
                  <button
                    class="ghost"
                    onclick={() => (confirmingPlate = undefined)}>Keep</button
                  ><button
                    class="secondary danger"
                    onclick={() => removePlate(p)}>Remove plate</button
                  >
                </div>
              {/if}
              {#if plate.lines.length > 0}
                <div class="plate-meta multi">
                  <button
                    class="plate-toppings-toggle"
                    class:changed={summary.hasChanges}
                    class:open={plateExpanded}
                    aria-expanded={plateExpanded}
                    aria-controls={platePanelId}
                    aria-label={`Plate ${p + 1} toppings`}
                    disabled={!editable}
                    onclick={() => togglePlateEditor(p)}
                    ><span>{summary.label}</span>
                    <span aria-hidden="true">{plateExpanded ? '▴' : '▾'}</span
                    ></button
                  >
                </div>
              {/if}
            {:else}
              <div class="plate-meta">
                <p class="plate-sides">Sides: {sidesText(plate)}</p>
                {#if plate.lines.length > 0}
                  <button
                    class="plate-toppings-toggle"
                    class:changed={summary.hasChanges}
                    class:open={plateExpanded}
                    aria-expanded={plateExpanded}
                    aria-controls={platePanelId}
                    aria-label="Plate toppings"
                    disabled={!editable}
                    onclick={() => togglePlateEditor(p)}
                    ><span>{summary.label}</span>
                    <span aria-hidden="true">{plateExpanded ? '▴' : '▾'}</span
                    ></button
                  >
                {/if}
              </div>
            {/if}
            {#if plateExpanded}
              <div
                id={platePanelId}
                class="inline-toppings plate-toppings"
                class:changed={summary.hasChanges}
                role="region"
                aria-label={multiPlate
                  ? `Edit toppings for plate ${p + 1}`
                  : 'Edit toppings for entire plate'}
              >
                <div class="plate-toppings-header">
                  <strong
                    >{multiPlate
                      ? `Whole plate ${p + 1}`
                      : 'Whole plate'}</strong
                  >
                  <span
                    >All {plural(totalTacos([plate]), 'taco')} on this plate</span
                  >
                </div>
                <div class="topping-grid">
                  {#each toppings as topping (topping)}{@const state =
                      plateToppingState(plate, topping)}<button
                      class="toggle topping"
                      class:mixed={state === 'mixed'}
                      aria-pressed={state === 'on'
                        ? 'true'
                        : state === 'off'
                          ? 'false'
                          : 'mixed'}
                      disabled={!editable}
                      onclick={() => applyPlateTopping(p, topping)}
                      ><span aria-hidden="true"
                        >{state === 'on'
                          ? '✓'
                          : state === 'off'
                            ? '✕'
                            : '−'}</span
                      >{topping}{#if state === 'mixed'}<small
                          class="mixed-tag"
                          aria-hidden="true">mixed</small
                        >{/if}</button
                    >{/each}{#if !summary.allPlain}<button
                      class="topping-reset plain"
                      disabled={!editable}
                      onclick={() => applyAllPlateToppings(p, toppings)}
                      >Plain</button
                    >{/if}{#if summary.anyWithout}<button
                      class="topping-reset"
                      class:full-row={!summary.allPlain}
                      disabled={!editable}
                      onclick={() => applyAllPlateToppings(p, [])}
                      >All toppings</button
                    >{/if}
                </div>
              </div>
            {/if}
            <ol
              class="saved-lines"
              aria-label={multiPlate ? `Plate ${p + 1} tacos` : 'Order tacos'}
            >
              {#each plate.lines as line, l (lineKey(line))}
                {@const where = multiPlate ? ` on plate ${p + 1}` : ''}
                {@const name = lineName(line)}
                {@const note = toppingNote(line.without)}
                {@const without = line.without ?? []}
                {@const expanded = isLineExpanded(p, line)}
                {@const panelId = `line-toppings-${p}-${l}`}
                <li class="saved-item">
                  <div class="saved-row">
                    <div class="saved-line" class:selected={expanded}>
                      <button
                        class="saved-select"
                        aria-expanded={expanded}
                        aria-controls={panelId}
                        aria-label={`Toppings for ${name}${where}`}
                        disabled={!editable}
                        onclick={() => toggleLineEditor(p, l)}
                      >
                        <span class="saved-copy"
                          ><strong>{line.protein}</strong>{#if note}<span
                              class="topping-note"
                              >{note}
                              <span aria-hidden="true"
                                >{expanded ? '▴' : '▾'}</span
                              ></span
                            >{:else}<span class="topping-hint"
                              >Toppings
                              <span aria-hidden="true"
                                >{expanded ? '▴' : '▾'}</span
                              ></span
                            >{/if}</span
                        >
                      </button>
                      <div
                        class="line-stepper"
                        role="group"
                        aria-label={`${name}${where} quantity`}
                      >
                        <button
                          class="step-button minus"
                          aria-label={`One fewer ${name}${where}`}
                          disabled={!editable || line.quantity <= 1}
                          onclick={() => stepLine(p, l, -1)}>−</button
                        ><span class="line-count">{line.quantity}</span><button
                          class="step-button plus"
                          aria-label={`One more ${name}${where}`}
                          disabled={!editable || line.quantity >= maxQuantity}
                          onclick={() => stepLine(p, l, 1)}>+</button
                        >
                      </div>
                    </div>
                    <button
                      class="remove-line"
                      aria-label={`Remove ${name}${where}`}
                      disabled={!editable}
                      onclick={() => {
                        const wasLast = plate.lines.length <= 1;
                        if (applyChange((d) => removeDraftLine(d, p, l))) {
                          if (wasLast && expandedTarget?.plate === p) {
                            expandedTarget = undefined;
                            splitOne = false;
                          }
                        }
                      }}>{@render icon('trash')}</button
                    >
                  </div>
                  {#if expanded}
                    <div
                      id={panelId}
                      class="inline-toppings"
                      class:changed={without.length > 0}
                      role="region"
                      aria-label={`Edit toppings for ${name}${where}`}
                    >
                      {#if line.quantity > 1}
                        <div
                          class="topping-scope"
                          role="group"
                          aria-label={`Apply topping changes to ${line.protein}`}
                        >
                          <span>Apply to</span>
                          <div class="scope-buttons">
                            <button
                              class="scope-pill"
                              aria-pressed={!splitOne}
                              disabled={!editable}
                              onclick={() => (splitOne = false)}
                              >All {line.quantity}</button
                            ><button
                              class="scope-pill"
                              aria-pressed={splitOne}
                              disabled={!editable}
                              onclick={() => (splitOne = true)}>Just 1</button
                            >
                          </div>
                        </div>
                      {/if}
                      <div class="topping-grid">
                        {#each toppings as topping (topping)}{@const on =
                            !without.includes(topping)}<button
                            class="toggle topping"
                            aria-pressed={on}
                            disabled={!editable}
                            onclick={() =>
                              toggleLineTopping(p, l, line, topping)}
                            ><span aria-hidden="true">{on ? '✓' : '✕'}</span
                            >{topping}</button
                          >{/each}{#if without.length > 0}<button
                            class="topping-reset"
                            disabled={!editable}
                            onclick={() => setLineToppings(p, l, line, [])}
                            >All toppings</button
                          >{:else}<button
                            class="topping-reset plain"
                            disabled={!editable}
                            onclick={() =>
                              setLineToppings(p, l, line, toppings)}
                            >Plain</button
                          >{/if}
                      </div>
                    </div>
                  {/if}
                </li>
              {:else}
                <li class="plate-empty">No tacos on this plate yet</li>
              {/each}
            </ol>
          </div>
        {/each}
      </section>
    {/if}
  {/snippet}

  <!-- Last in the form on every layout: the name is the final step before printing. -->
  {#snippet nameField(current: OrderDraft)}
    <div class="name-field">
      <label for="order-name">Customer name (optional)</label>
      <input
        id="order-name"
        type="text"
        autocomplete="off"
        autocapitalize="sentences"
        placeholder={fallbackName}
        value={current.name}
        disabled={!editable}
        aria-describedby="name-hint"
        oninput={(event) => changeName(event.currentTarget)}
      />
      <p id="name-hint">
        {current.submittedTicketId
          ? `Left blank, the ticket says “${fallbackName}”`
          : 'Left blank, the ticket uses the order number.'}
      </p>
    </div>
  {/snippet}

  <main class="builder-content">
    <div class="order-panel">
      {#if printerStatus.mode === 'pdf'}
        <p class="mode-banner" role="status">
          PDF development mode — no physical printing
        </p>
      {/if}
      {#if !checkingPrinter && !printerStatus.ready}
        <section class="notice error" role="alert">
          <strong>{printerIssueTitle}</strong>
          <p>{printerStatus.message}</p>
          <button
            class="secondary"
            onclick={() => void checkPrinter()}
            disabled={working}>Check printer</button
          >
        </section>
      {:else if printerStatus.ready && printerStatus.hardware?.paperLow}
        <section class="notice warning" role="status">
          <strong>Receipt paper is low</strong>
          <p>Load a fresh roll soon — printing still works.</p>
        </section>
      {/if}
      {#if recoveryNeeded}
        <section
          class="notice error recovery"
          id="print-recovery"
          tabindex="-1"
          aria-label="Print recovery"
        >
          {#if viewState.notice}<div role="alert">
              <strong
                >{viewState.conflict
                  ? 'Open in another tab'
                  : 'Database needs attention'}</strong
              >
              <p>{viewState.notice}</p>
            </div>
            {#if viewState.phase === 'blocked' && !viewState.conflict}
              <p>
                {healthRunning
                  ? 'Reconnecting…'
                  : 'Reconnecting automatically every few seconds.'}
              </p>
              <button
                class="secondary"
                onclick={() => void connectionCheck?.()}
                disabled={healthRunning}>Reconnect now</button
              >
            {/if}{/if}
          {#if formError}<p role="alert">{formError}</p>{/if}
          {#if last?.result && last.result.status !== 'accepted'}
            <strong
              >{last.result.status === 'outcome-unknown'
                ? printerStatus.mode === 'pdf'
                  ? 'Outcome unknown · check saved PDFs before continuing'
                  : 'Outcome unknown · check the printer before continuing'
                : 'Order submission failed'}</strong
            >
            <p>{last.result.message}</p>
            {#if needsConfirmation}
              <p>
                {printerStatus.mode === 'pdf'
                  ? 'A receipt PDF may have been saved. Check the saved PDFs. Nothing will be resent automatically.'
                  : printerStatus.mode === 'escpos'
                    ? 'The ticket may have printed. Check the network printer output before continuing. Nothing will be resent automatically.'
                    : 'The ticket may have printed or be queued. Check the output and pending CUPS jobs. Nothing will be resent automatically.'}
              </p>
              <label class="output-check"
                ><input
                  type="checkbox"
                  bind:checked={outputConfirmed}
                  disabled={working}
                /><span>I checked the output and am ready to continue.</span
                ></label
              >
            {:else}<p>
                No job was submitted. Resolve the issue, then deliberately
                reprint or start a new order.
              </p>{/if}
            <div class="recovery-actions">
              <button
                class="secondary"
                onclick={() => print(true)}
                disabled={!canSend}>Reprint saved order</button
              ><button
                class="ghost"
                onclick={startNewOrder}
                disabled={working ||
                  viewState.phase !== 'ready' ||
                  (needsConfirmation && !outputConfirmed)}>New order</button
              >
            </div>
          {/if}
        </section>
      {/if}

      {#if draft}
        <div class="order-heading wide-only">
          <h2>This order</h2>
          <span
            >{hasLines
              ? `${plural(totalTacos(plates), 'taco')}${multiPlate ? ` · ${plural(plates.length, 'plate')}` : ''}`
              : 'Nothing saved yet'}</span
          >
        </div>
        {#if !narrow}{@render orderList(draft)}{/if}
        {#if !hasLines && !multiPlate && !draft.submittedTicketId}
          <p class="empty-order wide-only">
            Tap a protein to add a taco. Each tap adds one more.
          </p>
        {/if}
      {/if}
    </div>
    <div class="editor-pane">
      <div class="editor-inner">
        {#if draft}
          <section class="taco-card" aria-labelledby="taco-title">
            {#if !draft.submittedTicketId}
              {#if multiPlate}<div
                  class="plate-strip"
                  role="group"
                  aria-label="Plates"
                >
                  {#each plates as plate, p (p)}<button
                      class="plate-tab"
                      aria-pressed={p === draft.activePlate}
                      disabled={!editable}
                      onclick={() => {
                        splitOne = false;
                        applyChange((d) => selectDraftPlate(d, p));
                      }}>Plate {p + 1} · {totalTacos([plate])}</button
                    >{/each}
                </div>{/if}
              <div class="taco-heading">
                <h1 id="taco-title">
                  {multiPlate
                    ? `Add tacos to plate ${draft.activePlate + 1}`
                    : 'Add tacos'}
                </h1>
              </div>
              <fieldset disabled={!editable}>
                <legend>Protein <span>Each tap adds one taco</span></legend>
                <div class="protein-grid">
                  {#each proteinChoices as { name: protein, offMenu } (protein)}{@const count =
                      activeCounts.get(protein) ?? 0}{@const target =
                      tapTarget(protein)}<button
                      class="protein"
                      class:added={count > 0}
                      disabled={!editable ||
                        (full && !target) ||
                        (target?.quantity ?? 0) >= maxQuantity}
                      onclick={() => tapProtein(protein)}
                      >{protein}{#if offMenu}<span class="off-menu"
                          >{' · off menu'}</span
                        >{/if}{#if count}<span
                          class="protein-count"
                          aria-hidden="true">{count}</span
                        >{/if}</button
                    >{:else}<p class="no-choices">
                      {menuMissing('proteins')}
                    </p>{/each}
                </div>
              </fieldset>
              <fieldset disabled={!editable}>
                <legend
                  >{multiPlate
                    ? `Sides for plate ${draft.activePlate + 1}`
                    : 'Sides'}
                  <span>Optional · whole plate</span></legend
                >
                <div class="side-grid">
                  {#each sideChoices as { name: side, offMenu } (side)}{@const selected =
                      !!activePlate?.sides.includes(side)}<button
                      class="toggle side"
                      aria-pressed={selected}
                      onclick={() =>
                        applyChange((d) =>
                          togglePlateSide(d, d.activePlate, side),
                        )}
                      ><span aria-hidden="true">{selected ? '✓' : '+'}</span
                      >{side}{#if offMenu}<span class="off-menu"
                          >{' · off menu'}</span
                        >{/if}</button
                    >{:else}{#if !menu}<p class="no-choices">
                        {menuMissing('sides')}
                      </p>{/if}{/each}
                </div>
              </fieldset>
              <button
                class="plate-add"
                disabled={!canAddPlate}
                onclick={() => applyChange(addDraftPlate)}>+ New plate</button
              >
            {:else}
              <h1 id="taco-title">Submitted order</h1>
              <ol class="submitted-plates" aria-label="Submitted plates">
                {#each draft.plates as plate, index (index)}<li>
                    <strong
                      >{draft.plates.length > 1
                        ? `Plate ${index + 1} · `
                        : ''}{plural(totalTacos([plate]), 'taco')} · {sidesText(
                        plate,
                      )}</strong
                    >
                    <p>
                      {plate.lines
                        .map((line) => `${line.quantity} ${lineName(line)}`)
                        .join(' + ')}
                    </p>
                  </li>{/each}
              </ol>
            {/if}
          </section>
        {:else}<section class="taco-card">
            <h1>Your tacos</h1>
            <p>
              {viewState.phase === 'blocked'
                ? 'Your order returns when the database reconnects.'
                : 'Loading your order…'}
            </p>
          </section>{/if}
        {#if draft && narrow}{@render orderList(draft)}{@render nameField(
            draft,
          )}{/if}

        <section class="order-tools">
          <button
            class="tools-toggle"
            aria-expanded={toolsOpen}
            aria-controls="order-tools-panel"
            onclick={toggleTools}
            >Order tools <span aria-hidden="true">{toolsOpen ? '−' : '+'}</span
            ></button
          >
          <div id="order-tools-panel" hidden={!toolsOpen}>
            {#if trackingEnabled}<a class="queue-link" href="/queue/"
                >On the Grill</a
              >{/if}

            <section aria-labelledby="usb-title" class="tools-card">
              <h2 id="usb-title">Printer settings</h2>
              <p>
                {checkingPrinter
                  ? 'Checking printer…'
                  : printerStatus.ready
                    ? printerStatus.mode === 'pdf'
                      ? 'PDF saving ready'
                      : printerStatus.mode === 'escpos'
                        ? 'Network printing ready'
                        : 'USB printing ready'
                    : 'Printer needs attention'}
              </p>
              <p>
                {printerStatus.mode === 'pdf'
                  ? 'Orders are saved as receipt PDFs on this server.'
                  : printerStatus.mode === 'escpos'
                    ? 'Orders print directly to the network receipt printer over the local network.'
                    : 'Orders print to the USB printer attached to this server.'}
              </p>
              <dl>
                <dt>Printer</dt>
                <dd>
                  {printerStatus.mode === 'pdf'
                    ? 'PDF files'
                    : printerStatus.mode === 'escpos'
                      ? 'Epson TM-T88V (ESC/POS)'
                      : 'Star TSP143IIIU'}
                </dd>
                <dt>
                  {printerStatus.mode === 'pdf'
                    ? 'Output'
                    : printerStatus.mode === 'escpos'
                      ? 'Address'
                      : 'CUPS queue'}
                </dt>
                <dd>
                  {printerStatus.queue ??
                    'Unavailable until the service responds'}
                </dd>
                {#if printerStatus.hardware}
                  <dt>Status</dt>
                  <dd>
                    {printerStatus.hardware.online ? 'Online' : 'Offline'}
                  </dd>
                  <dt>Cover</dt>
                  <dd>
                    {printerStatus.hardware.coverOpen ? 'Open' : 'Closed'}
                  </dd>
                  <dt>Paper</dt>
                  <dd>
                    {printerStatus.hardware.paperOut
                      ? 'Out of paper'
                      : printerStatus.hardware.paperLow
                        ? 'Low'
                        : 'OK'}
                  </dd>
                  {#if printerStatus.hardware.error}
                    <dt>Hardware</dt>
                    <dd>Error reported</dd>
                  {/if}
                {/if}
              </dl>
              <p>{printerStatus.message}</p>
              <button
                class="secondary"
                onclick={() => void checkPrinter()}
                disabled={working || checkingPrinter}
                >{checkingPrinter
                  ? 'Checking printer…'
                  : 'Check printer'}</button
              >
              {#if printerStatus.mode === 'escpos'}<details>
                  <summary>Network printer setup</summary>
                  <ol>
                    <li>
                      Connect the Epson TM-T88V Ethernet interface to the local
                      network and assign it a static IP (DHCP reservation).
                    </li>
                    <li>
                      Select Network (Epson ESC/POS) and enter the printer’s IP
                      address in the Admin Station tab, or set
                      <code>ORDER_PAD_PRINT_MODE=escpos</code> and
                      <code>ORDER_PAD_PRINTER_HOST</code>.
                    </li>
                    <li>
                      Use Check printer to verify the printer is online, its
                      cover is closed, and paper is loaded.
                    </li>
                  </ol>
                  <p>
                    Always check physical output before deliberately reprinting.
                  </p>
                </details>{:else if printerStatus.mode !== 'pdf'}<details>
                  <summary>Server setup</summary>
                  <ol>
                    <li>
                      Connect the Star printer’s USB-B port to this server and
                      power the printer on.
                    </li>
                    <li>
                      Configure a local USB CUPS queue with the Star TSP100
                      Cutter driver. Set <code>ORDER_PAD_QUEUE</code> to that queue
                      when starting the Order Pad service.
                    </li>
                    <li>
                      Verify a CUPS test print, then open this server’s Order
                      Pad address on your ordering device.
                    </li>
                  </ol>
                  <p>
                    Queue readiness and accepted submissions do not verify
                    physical output. Check paper, power, USB, and pending CUPS
                    jobs before reprinting.
                  </p>
                </details>{/if}
              <details>
                <summary>Connection and database</summary>
                <p>
                  {online ? 'Network available' : 'Device offline'} · {offlineStatus}
                </p>
                <p>
                  Drafts, order numbers and print history are saved in the
                  station’s local database. The server and database must run on
                  the same machine. Keep one active Order Pad tab per station.
                </p>
              </details>
            </section>
            {#if draft && !draft.submittedTicketId}<details class="tools-card">
                <summary>Ticket preview</summary>
                <div aria-label="Preparation ticket preview">
                  {#if preview.length}{@render receipt(preview)}{:else}<p>
                      {printProblem}
                    </p>{/if}
                </div>
              </details>{/if}
            {#if viewState.ticket}<section class="tools-card">
                <h2>Last submitted order</h2>
                <p>
                  #{viewState.ticket.reference} · {viewState.ticket.displayName}
                </p>
                <p>
                  {last?.result?.status === 'accepted'
                    ? `${last.reprint ? 'Reprint' : 'Order'} submitted — ${viewState.ticket.displayName}`
                    : last?.result?.message}
                </p>
                <details>
                  <summary>View last receipt</summary>
                  <div aria-label="Last submitted ticket preview">
                    {@render receipt(lastPreview)}
                  </div>
                </details>
                {#if printerStatus.mode === 'pdf' && lastPdf}
                  <a
                    class="queue-link"
                    href={`/api/receipts/${lastPdf.id}.pdf`}
                    target="_blank"
                    rel="noopener">View PDF</a
                  >
                {/if}
                <details>
                  <summary>Print attempts ({viewState.attempts.length})</summary
                  >
                  <ol>
                    {#each [...viewState.attempts].reverse() as attempt (attempt.id)}<li
                      >
                        <strong
                          >{attempt.reprint ? 'REPRINT' : 'ORDER'} · {attemptChannelLabel(
                            attempt,
                          )}{attempt.customerCopy
                            ? ' · Customer copy'
                            : ''}</strong
                        >
                        <p>
                          {new Date(attempt.startedAt).toLocaleString()} · {attempt
                            .result?.status ?? 'Awaiting response'}
                        </p>
                        <p>
                          {attempt.result?.message ??
                            'Intent saved before sending.'}
                        </p>
                      </li>{/each}
                  </ol>
                </details>
              </section>{/if}
            {#if draft && !recoveryNeeded}<button
                class="ghost"
                onclick={startNewOrder}
                disabled={working ||
                  viewState.phase !== 'ready' ||
                  (needsConfirmation && !outputConfirmed) ||
                  (!draft.submittedTicketId &&
                    !hasLines &&
                    !multiPlate &&
                    !unfinished &&
                    !draft.name)}>New order</button
              >{/if}
          </div>
        </section>
      </div>
    </div>
  </main>

  <footer class="builder-actions">
    {#if draft && !narrow}{@render nameField(draft)}{/if}
    {#if working}<p class="problem" role="status">
        {viewState.phase === 'saving' ? 'Saving order…' : 'Submitting order…'}
      </p>{:else if problem}<p class="problem" role="status" id="print-help">
        {problem}
      </p>{/if}
    <label class="output-check customer-copy"
      ><input
        type="checkbox"
        bind:checked={customerCopy}
        disabled={working}
        aria-describedby="customer-copy-hint"
      /><span
        >Customer copy <small id="customer-copy-hint"
          >Also prints a slip with the order number and name</small
        ></span
      ></label
    >
    <button
      class="primary print-button"
      aria-describedby={problem ? 'print-help' : undefined}
      onclick={() => print(false)}
      disabled={!canSend || !editable || !prepared}
      >{working
        ? 'Submitting…'
        : tacoCount
          ? `Print order · ${plural(tacoCount, 'taco')}`
          : 'Print order'}</button
    >
  </footer>
</div>

<style>
  .builder-app {
    max-width: none;
    display: grid;
    grid-template-areas: 'header' 'tally' 'content' 'actions';
    grid-template-rows: 60px auto minmax(0, 1fr) auto;
  }
  .builder-header {
    grid-area: header;
  }
  .tally-bar {
    grid-area: tally;
    position: sticky;
    top: 0;
    z-index: 5;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 8px 16px;
    background: var(--surface-page);
    border-bottom: 1px solid var(--border-soft);
  }
  .tally-total {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-height: 64px;
    padding: 8px 14px;
    border: 1px solid var(--border-soft);
    border-radius: var(--radius-card);
    background: var(--surface-card);
    color: var(--text-heading);
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-shadow: var(--shadow-sm);
  }
  .tally-total[aria-expanded='true'] {
    border-color: var(--brand);
    box-shadow: 0 0 0 2px var(--brand);
  }
  .tally-total.today {
    background: var(--surface-accent);
  }
  .tally-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .tally-figure {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .tally-number {
    font-size: 30px;
    line-height: 1.05;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .tally-unit {
    font-size: 14px;
    color: var(--text-muted);
  }
  .tally-breakdown {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .tally-chip,
  .tally-empty {
    padding: 6px 12px;
    border-radius: var(--radius-pill);
    background: var(--surface-card);
    border: 1px solid var(--border-soft);
    font-size: 14px;
  }
  .tally-chip strong {
    font-variant-numeric: tabular-nums;
  }
  .builder-content {
    grid-area: content;
    display: grid;
    grid-template-areas: 'order' 'editor';
    grid-template-rows: auto 1fr;
    align-content: start;
    gap: 0;
    padding: 0;
  }
  .order-panel {
    grid-area: order;
    min-width: 0;
    padding: 16px 16px 0;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .editor-pane {
    grid-area: editor;
    min-width: 0;
    padding: 20px 16px 24px;
  }
  .editor-inner {
    max-width: 880px;
    margin: 0 auto;
  }
  /* On phones the order list sits between the protein buttons and the tools. */
  .editor-inner > :global(.saved-section),
  .editor-inner > .name-field {
    margin-top: 20px;
  }
  .builder-actions {
    grid-area: actions;
    position: sticky;
    bottom: 0;
  }
  .wide-only {
    display: none;
  }
  .order-heading {
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .order-heading h2 {
    margin: 0;
    font-size: 22px;
    line-height: 1.2;
    letter-spacing: -0.015em;
    color: var(--text-heading);
  }
  .order-heading > span {
    font-size: 13px;
    color: var(--text-muted);
  }
  .empty-order {
    margin: 0;
    padding: 20px 16px;
    border-radius: var(--radius-card);
    border: 1.5px dashed var(--border-strong);
    text-align: center;
    font-size: 14px;
    line-height: 1.55;
    color: var(--text-muted);
  }
  @media (min-width: 760px) {
    .builder-app {
      grid-template-areas: 'header header' 'tally order' 'editor order' 'editor actions';
      grid-template-columns: minmax(0, 1fr) clamp(340px, 32vw, 400px);
      grid-template-rows: 60px auto minmax(0, 1fr) auto;
    }
    .tally-bar {
      position: static;
      width: 100%;
      max-width: 936px;
      justify-self: center;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      padding: 14px 28px 6px;
      background: transparent;
      border-bottom: 0;
    }
    .builder-content {
      display: contents;
    }
    .editor-pane {
      overflow-y: auto;
      min-height: 0;
      padding: 10px 28px 28px;
      scroll-padding-top: 16px;
    }
    .order-panel {
      min-height: 0;
      overflow-y: auto;
      padding: 18px 20px 16px;
      gap: 16px;
      border-left: 1px solid var(--border-soft);
      background: var(--surface-sunken);
      scroll-padding-top: 18px;
    }
    .builder-actions {
      position: static;
      padding: 12px 20px 16px;
      gap: 10px;
      border-left: 1px solid var(--border-soft);
      box-shadow: 0 -4px 16px
        color-mix(in oklch, var(--ink-900) 5%, transparent);
    }
    .builder-actions :global(.name-field) {
      gap: 4px;
    }
    .builder-actions :global(.name-field label) {
      font-size: 13px;
      font-weight: 600;
    }
    .builder-actions :global(.name-field input) {
      min-height: 46px;
      padding: 8px 12px;
    }
    .builder-actions :global(.name-field p) {
      font-size: 12px;
      line-height: 1.35;
    }
    .builder-actions :global(.print-button) {
      min-height: 54px;
    }
    .wide-only {
      display: block;
    }
    .order-heading {
      display: flex;
    }
    .print-toast {
      left: auto;
      right: 16px;
      width: 380px;
    }
    .taco-card {
      padding: 20px 22px;
      gap: 18px;
    }
    .protein {
      min-height: 92px;
      font-size: 19px;
    }
  }
  @media (min-width: 960px) {
    .tally-total {
      flex-direction: row;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      min-height: 52px;
      padding: 10px 18px;
    }
    .tally-number {
      font-size: 26px;
    }
  }
  @media (min-width: 1100px) {
    .tally-bar {
      max-width: 960px;
      padding: 16px 40px 6px;
      gap: 12px;
    }
    .editor-pane {
      padding: 12px 40px 32px;
    }
    .taco-card {
      padding: 24px 28px;
      gap: 22px;
    }
    .protein-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }
    .protein {
      min-height: 124px;
      font-size: 21px;
    }
  }
</style>
