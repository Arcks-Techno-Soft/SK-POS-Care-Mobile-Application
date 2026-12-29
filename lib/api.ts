/**
 * SK-POS Support API client.
 *
 * One `Api` instance is created by the auth provider. It reads the current
 * server URL and JWT lazily through getters so it never goes stale, and calls
 * `onUnauthorized` when the backend rejects the token (401).
 */

import type { DeleteReasonCode } from './deleteReasons';
import type {
  Analytics,
  BusinessSuggestion,
  ChargesSummary,
  ClosePreview,
  FieldSignLink,
  InstallationDetail,
  InstallationEvent,
  InstallationListItem,
  InstallationNote,
  Page,
  PdfLink,
  PickedDocument,
  PickedImage,
  RosterContact,
  Shipment,
  SpareCatalogItem,
  SubEngineer,
  TicketDetail,
  TicketEvent,
  TicketListItem,
  TokenResponse,
  WarrantyCheckResult,
  User,
  WorkNote,
} from './types';

export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

function extractMessage(data: unknown, status: number): string {
  if (typeof data === 'string' && data.trim()) return data;
  if (data && typeof data === 'object') {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => (d && typeof d === 'object' ? (d as { msg?: string }).msg : null))
        .filter(Boolean);
      if (msgs.length) return msgs.join('\n');
    }
  }
  if (status === 403) return 'You do not have permission to do that.';
  if (status === 404) return 'Not found.';
  if (status === 409) return 'That conflicts with the current state.';
  return `Request failed (${status}).`;
}

interface ApiConfig {
  getBaseUrl: () => string;
  getToken: () => string | null;
  onUnauthorized: () => void;
}

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined | null>;
  json?: unknown;
  form?: FormData;
  noAuthRedirect?: boolean;
}

/** Normalise a user-entered host into a clean base URL. */
export function normalizeBaseUrl(input: string): string {
  let url = input.trim();
  if (!url) return url;
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, '');
}

export class Api {
  private cfg: ApiConfig;

  constructor(cfg: ApiConfig) {
    this.cfg = cfg;
  }

  private async request<T>(
    method: string,
    path: string,
    opts: RequestOptions = {},
  ): Promise<T> {
    const base = normalizeBaseUrl(this.cfg.getBaseUrl());
    if (!base) {
      throw new ApiError(0, 'No server URL set.');
    }

    let url = `${base}/api/v1${path}`;
    if (opts.query) {
      const qs = Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
      if (qs) url += `?${qs}`;
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = this.cfg.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    let body: string | FormData | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      // Let fetch set the multipart boundary itself.
      body = opts.form;
    }

    // Fail fast instead of spinning forever when the host is unreachable.
    const controller = new AbortController();
    const timeoutMs = opts.form ? 45000 : 20000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetch(url, { method, headers, body, signal: controller.signal });
    } catch (e) {
      const aborted = (e as Error)?.name === 'AbortError';
      throw new ApiError(
        0,
        aborted
          ? 'The server is taking too long to respond. It may be busy or your connection may be slow — please try again in a moment.'
          : 'Could not connect to the server. Check your internet connection and try again.',
      );
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401) {
      if (!opts.noAuthRedirect) this.cfg.onUnauthorized();
      throw new ApiError(401, 'Your session has expired. Please sign in again.');
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    let data: unknown;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!res.ok) {
      throw new ApiError(res.status, extractMessage(data, res.status), data);
    }
    return data as T;
  }

  private appendImages(form: FormData, field: string, images: PickedImage[]): void {
    for (const img of images) {
      form.append(field, {
        uri: img.uri,
        name: img.name,
        type: img.type,
      } as unknown as Blob);
    }
  }

  /* ---------------- auth ---------------- */

  login(username: string, password: string): Promise<TokenResponse> {
    return this.request<TokenResponse>('POST', '/auth/login', {
      json: { username, password },
      noAuthRedirect: true,
    });
  }

  me(): Promise<User> {
    return this.request<User>('GET', '/auth/me');
  }

  /* ---------------- push notifications ---------------- */

  registerPushToken(token: string, platform: string): Promise<void> {
    return this.request<void>('POST', '/admin/push/register', {
      json: { token, platform },
    });
  }

  unregisterPushToken(token: string): Promise<void> {
    return this.request<void>('POST', '/admin/push/unregister', {
      json: { token },
    });
  }

  /* ---------------- tickets ---------------- */

  /**
   * Create a ticket on behalf of a customer.
   *
   * Mirrors the public customer form: POST /tickets as multipart, with the
   * ticket data JSON-encoded under `payload` and optional `files`.
   * Returns 409 with a DuplicateInfo body if the serial number already has
   * an open ticket inside the dedup window — surface it to the user instead
   * of treating it as a hard error.
   */
  createTicket(
    body: {
      business_name: string;
      contact_name: string;
      phone: string;
      email?: string;
      business_type: string;
      address_line1: string;
      address_line2?: string;
      address_line3?: string;
      city: string;
      state: string;
      pincode: string;
      latitude?: number;
      longitude?: number;
      product_category: string;
      serial_number: string;
      issue_category: string;
      description: string;
      preferred_contact_time?: string;
      contact_person_profile?: string;
    },
    images: PickedImage[],
  ): Promise<TicketDetail> {
    const form = new FormData();
    form.append('payload', JSON.stringify(body));
    this.appendImages(form, 'files', images);
    return this.request('POST', '/tickets', { form });
  }

  /**
   * Distinct business names starting with `q`, from past tickets and
   * installations — feeds the business-name autocomplete on staff forms.
   */
  suggestBusinessNames(q: string): Promise<BusinessSuggestion[]> {
    return this.request('GET', '/admin/business-name-suggestions', { query: { q } });
  }

  listTickets(params: {
    status?: string;
    severity?: string;
    product?: string;
    search?: string;
    created_within_days?: number;
    assigned_engineer_id?: number;
    limit?: number;
    offset?: number;
  }): Promise<Page<TicketListItem>> {
    return this.request('GET', '/admin/tickets', { query: params });
  }

  getTicket(reference: string): Promise<TicketDetail> {
    return this.request('GET', `/admin/tickets/${reference}`);
  }

  ticketEvents(reference: string): Promise<TicketEvent[]> {
    return this.request('GET', `/admin/tickets/${reference}/events`);
  }

  ticketNotes(reference: string): Promise<WorkNote[]> {
    return this.request('GET', `/admin/tickets/${reference}/notes`);
  }

  addTicketNote(
    reference: string,
    body: string,
    images: PickedImage[],
  ): Promise<WorkNote> {
    const form = new FormData();
    form.append('body', body);
    this.appendImages(form, 'images', images);
    return this.request('POST', `/admin/tickets/${reference}/notes`, { form });
  }

  acknowledgeTicket(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/acknowledge`);
  }

  assignTicket(reference: string, engineerId: number): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/assign`, {
      json: { engineer_id: engineerId },
    });
  }

  selfAssignTicket(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/self-assign`);
  }

  /** Manager/Admin/Owner: park a ticket. Status and assignee are untouched —
   *  it just stops counting toward open jobs and freezes until resumed. */
  holdTicket(reference: string, reason: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/hold`, {
      json: { reason },
    });
  }

  /** Assigned engineer: hand the ticket back with a mandatory reason.
   *  ASSIGNED/ACCEPTED → ACKNOWLEDGED; Admins/Managers get notified. */
  declineTicket(reference: string, reason: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/decline`, {
      json: { reason },
    });
  }

  /** Undo one mistaken tap: ACCEPTED → ASSIGNED or RESOLVING → ACCEPTED.
   *  Blocked once a work attempt exists. */
  rollbackTicket(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/rollback`);
  }

  /** Manager/Admin/Owner: lift a hold; work continues where it stopped. */
  resumeTicket(reference: string, note?: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/resume`, {
      json: { note: note ?? null },
    });
  }

  /** Credit (or clear, with null) the sales rep for this service call. */
  setTicketSalesRep(reference: string, salesRepId: number | null): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/sales-rep`, {
      json: { sales_rep_id: salesRepId },
    });
  }

  /** Add a co-assigned engineer (extra app user) to the same visit. */
  addEngineer(reference: string, engineerId: number): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/engineers`, {
      json: { engineer_id: engineerId },
    });
  }

  /** Remove a co-assigned engineer from the ticket. */
  removeEngineer(reference: string, engineerId: number): Promise<TicketDetail> {
    return this.request('DELETE', `/admin/tickets/${reference}/engineers/${engineerId}`);
  }

  acceptTicket(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/accept`);
  }

  /** Admin/Owner: summary + pending checklist shown before force-closing. */
  closePreview(reference: string): Promise<ClosePreview> {
    return this.request('GET', `/admin/tickets/${reference}/close-preview`);
  }

  /** Admin/Owner: close a ticket from any status (reason required). */
  forceCloseTicket(reference: string, reason: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/force-close`, {
      json: { reason },
    });
  }

  /**
   * Admin/Manager/assignee: record out-of-warranty payment. Does NOT close the
   * ticket — paying in full hands it to an Admin for verification.
   */
  collectPayment(reference: string, amountInr: number): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/collect-payment`, {
      json: { amount_collected_inr: amountInr },
    });
  }

  /**
   * Admin/Super Admin only: confirm the collected money actually arrived, which
   * closes the ticket if the work is otherwise signed off.
   */
  verifyPayment(reference: string, note?: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/verify-payment`, {
      json: { note: note?.trim() || null },
    });
  }

  /** Admin / Super Admin: soft-delete a ticket in any status. A reason is
   * required: a preset code, plus free text (required when the code is OTHER). */
  deleteTicket(
    reference: string,
    reasonCode: DeleteReasonCode,
    reason?: string,
  ): Promise<TicketDetail> {
    return this.request('DELETE', `/admin/tickets/${reference}`, {
      json: { reason_code: reasonCode, reason: reason?.trim() || null },
    });
  }

  startWork(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/start-work`);
  }

  /** Begin a new work attempt (auto-starts work from ACCEPTED). */
  startTicketAttempt(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/attempts`);
  }

  /** End the given open work attempt. */
  endTicketAttempt(reference: string, attemptId: number): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/attempts/${attemptId}/end`);
  }

  resolveTicket(reference: string, summary: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/resolve`, {
      json: { summary },
    });
  }

  updateWarranty(reference: string, warranty_status: string): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/warranty`, {
      json: { warranty_status },
    });
  }

  /**
   * Look the ticket's serial number up in the warranty registry.
   *
   * The server applies the verdict itself when unambiguous. If it would
   * overturn an existing status (or an AMC), it returns requires_confirmation
   * WITHOUT applying — re-send with confirm=true once the user accepts.
   * Admin / Super Admin / Manager only.
   */
  checkWarranty(reference: string, confirm = false): Promise<WarrantyCheckResult> {
    return this.request('POST', `/admin/tickets/${reference}/check-warranty`, {
      json: { confirm },
    });
  }

  updateSeverity(reference: string, severity: string): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/severity`, {
      json: { severity },
    });
  }

  setServiceType(reference: string, service_type: string): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/service-type`, {
      json: { service_type },
    });
  }

  updateThirdPartyInfo(
    reference: string,
    info: {
      third_party_device_name: string;
      third_party_issue_info: string;
      third_party_ticket_ref: string;
    },
  ): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/third-party-info`, {
      json: info,
    });
  }

  /** Correct the customer / contact details. Editable until the ticket closes. */
  updateTicketCustomer(
    reference: string,
    body: {
      business_name: string;
      contact_name: string;
      phone: string;
      email?: string | null;
      business_type: string;
      contact_person_profile?: string | null;
    },
  ): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/customer`, { json: body });
  }

  /** Correct the site address / location. Editable until the ticket closes. */
  updateTicketAddress(
    reference: string,
    body: {
      address_line1: string;
      address_line2?: string | null;
      address_line3?: string | null;
      city: string;
      state: string;
      pincode: string;
      latitude?: number | null;
      longitude?: number | null;
    },
  ): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/address`, { json: body });
  }

  /** Correct the device serial number. Manager and above, until the ticket closes. */
  updateTicketSerial(reference: string, serial_number: string): Promise<TicketDetail> {
    return this.request('PATCH', `/admin/tickets/${reference}/serial`, {
      json: { serial_number },
    });
  }

  signTicketCustomer(
    reference: string,
    signerName: string,
    signatureUri: string,
  ): Promise<TicketDetail> {
    const form = new FormData();
    form.append('signer_name', signerName);
    form.append('signature', {
      uri: signatureUri,
      name: 'customer-signature.png',
      type: 'image/png',
    } as unknown as Blob);
    return this.request('POST', `/admin/tickets/${reference}/sign-customer`, { form });
  }

  /**
   * Engineer countersign — closes the ticket. An optional customer photo,
   * captured at this final step, is bundled in and embedded in the PDF.
   */
  signTicketEngineer(
    reference: string,
    signatureUri: string,
    photo?: PickedImage,
  ): Promise<TicketDetail> {
    const form = new FormData();
    form.append('signature', {
      uri: signatureUri,
      name: 'engineer-signature.png',
      type: 'image/png',
    } as unknown as Blob);
    if (photo) this.appendImages(form, 'photo', [photo]);
    return this.request('POST', `/admin/tickets/${reference}/sign-engineer`, { form });
  }

  /** Third-party tickets: the assignee confirms sign-off, with no signature. */
  confirmTicketSignoff(reference: string): Promise<TicketDetail> {
    return this.request('POST', `/admin/tickets/${reference}/confirm-signoff`);
  }

  fieldSignLink(reference: string): Promise<FieldSignLink> {
    return this.request('POST', `/admin/tickets/${reference}/field-sign-link`);
  }

  getTicketPdf(reference: string): Promise<PdfLink> {
    return this.request('GET', `/admin/tickets/${reference}/pdf`);
  }

  regenerateTicketPdf(reference: string): Promise<PdfLink> {
    return this.request('POST', `/admin/tickets/${reference}/pdf/regenerate`);
  }

  /* ---------------- sub-engineers ---------------- */

  listSubEngineers(reference: string): Promise<SubEngineer[]> {
    return this.request('GET', `/admin/tickets/${reference}/sub-engineers`);
  }

  subEngineerSuggestions(reference: string): Promise<RosterContact[]> {
    return this.request('GET', `/admin/tickets/${reference}/sub-engineer-suggestions`);
  }

  addSubEngineer(
    reference: string,
    body: { roster_id?: number; name?: string; phone?: string; location?: string },
  ): Promise<SubEngineer> {
    return this.request('POST', `/admin/tickets/${reference}/sub-engineers`, {
      json: body,
    });
  }

  updateSubEngineerFee(
    reference: string,
    subId: number,
    feeInr: number,
  ): Promise<SubEngineer> {
    return this.request('PATCH', `/admin/tickets/${reference}/sub-engineers/${subId}`, {
      json: { fee_inr: feeInr },
    });
  }

  removeSubEngineer(reference: string, subId: number): Promise<void> {
    return this.request('DELETE', `/admin/tickets/${reference}/sub-engineers/${subId}`);
  }

  /* ---------------- spares & charges ---------------- */

  spareCatalog(product?: string): Promise<SpareCatalogItem[]> {
    return this.request('GET', '/admin/spare-catalog', { query: { product } });
  }

  getCharges(reference: string): Promise<ChargesSummary> {
    return this.request('GET', `/admin/tickets/${reference}/charges`);
  }

  addSpare(
    reference: string,
    body: { catalog_id?: number; name?: string; unit_price_inr?: number; quantity?: number },
  ): Promise<unknown> {
    return this.request('POST', `/admin/tickets/${reference}/spares`, { json: body });
  }

  updateSpare(
    reference: string,
    spareId: number,
    body: { unit_price_inr?: number; quantity?: number },
  ): Promise<unknown> {
    return this.request('PATCH', `/admin/tickets/${reference}/spares/${spareId}`, {
      json: body,
    });
  }

  removeSpare(reference: string, spareId: number): Promise<void> {
    return this.request('DELETE', `/admin/tickets/${reference}/spares/${spareId}`);
  }

  updateServiceFee(reference: string, serviceFeeInr: number): Promise<ChargesSummary> {
    return this.request('PATCH', `/admin/tickets/${reference}/service-fee`, {
      json: { service_fee_inr: serviceFeeInr },
    });
  }

  /* ---------------- shipments ---------------- */

  listShipments(reference: string): Promise<Shipment[]> {
    return this.request('GET', `/admin/tickets/${reference}/shipments`);
  }

  createShipment(
    reference: string,
    body: {
      courier_name: string;
      tracking_id?: string;
      items: { catalog_id?: number; name?: string; quantity?: number }[];
    },
  ): Promise<Shipment> {
    return this.request('POST', `/admin/tickets/${reference}/shipments`, { json: body });
  }

  deliverShipment(reference: string, shipmentId: number): Promise<Shipment> {
    return this.request(
      'POST',
      `/admin/tickets/${reference}/shipments/${shipmentId}/deliver`,
    );
  }

  /* ---------------- engineers / users ---------------- */

  // Includes SALES-role users so service calls + installations can be assigned
  // to a sales rep as well as an engineer. Each carries its `role` so the picker
  // can tag sales reps.
  listEngineers(): Promise<User[]> {
    return this.request('GET', '/admin/engineers?include_sales_reps=true');
  }

  listSalesReps(): Promise<User[]> {
    return this.request('GET', '/admin/sales-reps');
  }

  listUsers(): Promise<User[]> {
    return this.request('GET', '/admin/users');
  }

  createUser(body: {
    first_name: string;
    last_name: string;
    phone: string;
    email: string;
    username: string;
    password: string;
    role: string;
    district?: string;
    is_sales_rep?: boolean;
  }): Promise<{ user: User }> {
    return this.request('POST', '/admin/users', { json: body });
  }

  setUserActive(userId: number, active: boolean): Promise<User> {
    return this.request('PATCH', `/admin/users/${userId}/active`, {
      json: { active },
    });
  }

  setUserSalesRep(userId: number, isSalesRep: boolean): Promise<User> {
    return this.request('PATCH', `/admin/users/${userId}/sales-rep`, {
      json: { is_sales_rep: isSalesRep },
    });
  }

  /** Super Admin only: change a user's role.
   *  role ∈ SUPER_ADMIN | ADMIN | MANAGER | ENGINEER | SALES.
   *  The backend returns 400 if you try to remove your own Super Admin role. */
  setUserRole(userId: number, role: string): Promise<User> {
    return this.request('PATCH', `/admin/users/${userId}/role`, {
      json: { role },
    });
  }

  /* ---------------- sub-engineer roster ---------------- */

  listRoster(district?: string, includeInactive = false): Promise<RosterContact[]> {
    return this.request('GET', '/admin/sub-engineer-roster', {
      query: { district, include_inactive: includeInactive },
    });
  }

  createRosterContact(body: {
    name: string;
    phone: string;
    district: string;
  }): Promise<RosterContact> {
    return this.request('POST', '/admin/sub-engineer-roster', { json: body });
  }

  updateRosterContact(
    entryId: number,
    body: { name?: string; phone?: string; district?: string; active?: boolean },
  ): Promise<RosterContact> {
    return this.request('PATCH', `/admin/sub-engineer-roster/${entryId}`, {
      json: body,
    });
  }

  /* ---------------- analytics ---------------- */

  analytics(days: number): Promise<Analytics> {
    return this.request('GET', '/admin/analytics', { query: { days } });
  }

  /* ---------------- installations ---------------- */

  listInstallations(params: {
    status?: string;
    search?: string;
    created_within_days?: number;
    assigned_engineer_id?: number;
    limit?: number;
    offset?: number;
  }): Promise<Page<InstallationListItem>> {
    return this.request('GET', '/admin/installations', { query: params });
  }

  getInstallation(reference: string): Promise<InstallationDetail> {
    return this.request('GET', `/admin/installations/${reference}`);
  }

  createInstallation(body: {
    business_name: string;
    business_category: string;
    contact_name: string;
    phone: string;
    email?: string;
    invoice_number: string;
    products_for_installation: string;
    /** Planned on-site date, "yyyy-mm-dd". Omit or send null for none. */
    expected_installation_date?: string | null;
    address_line1: string;
    address_line2?: string;
    address_line3?: string;
    city: string;
    state: string;
    pincode: string;
    latitude?: number;
    longitude?: number;
    assigned_engineer_id?: number;
    sales_rep_id?: number;
  }): Promise<InstallationDetail> {
    return this.request('POST', '/admin/installations', { json: body });
  }

  updateInstallationAddress(
    reference: string,
    body: {
      address_line1: string;
      address_line2?: string | null;
      address_line3?: string | null;
      city: string;
      state: string;
      pincode: string;
      latitude?: number | null;
      longitude?: number | null;
    },
  ): Promise<InstallationDetail> {
    return this.request('PATCH', `/admin/installations/${reference}/address`, {
      json: body,
    });
  }

  /** Correct the customer / contact details. Editable until the installation closes. */
  updateInstallationCustomer(
    reference: string,
    body: {
      business_name: string;
      business_category: string;
      contact_name: string;
      phone: string;
      email?: string | null;
    },
  ): Promise<InstallationDetail> {
    return this.request('PATCH', `/admin/installations/${reference}/customer`, { json: body });
  }

  /** Set, change, or clear the planned on-site date. Admin / Manager only.
   *  Pass null to clear it. Changing it re-arms the WhatsApp heads-up that
   *  goes to Super Admin / Admin / Managers ahead of the visit. */
  setInstallationExpectedDate(
    reference: string,
    date: string | null,
  ): Promise<InstallationDetail> {
    return this.request('PATCH', `/admin/installations/${reference}/expected-date`, {
      json: { expected_installation_date: date },
    });
  }

  setInstallationSalesRep(
    reference: string,
    salesRepId: number | null,
  ): Promise<InstallationDetail> {
    return this.request('PATCH', `/admin/installations/${reference}/sales-rep`, {
      json: { sales_rep_id: salesRepId },
    });
  }

  installationEvents(reference: string): Promise<InstallationEvent[]> {
    return this.request('GET', `/admin/installations/${reference}/events`);
  }

  installationNotes(reference: string): Promise<InstallationNote[]> {
    return this.request('GET', `/admin/installations/${reference}/notes`);
  }

  addInstallationNote(
    reference: string,
    body: string,
    images: PickedImage[],
  ): Promise<InstallationNote> {
    const form = new FormData();
    form.append('body', body);
    this.appendImages(form, 'images', images);
    return this.request('POST', `/admin/installations/${reference}/notes`, { form });
  }

  assignInstallation(reference: string, engineerId: number): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/assign`, {
      json: { engineer_id: engineerId },
    });
  }

  selfAssignInstallation(reference: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/self-assign`);
  }

  /** Assigned engineer: hand the installation back (ASSIGNED → NEW).
   *  Mirrors declineTicket. */
  declineInstallation(reference: string, reason: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/decline`, {
      json: { reason },
    });
  }

  /** Manager/Admin/Owner: park an installation. Mirrors holdTicket. */
  holdInstallation(reference: string, reason: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/hold`, {
      json: { reason },
    });
  }

  /** Manager/Admin/Owner: lift a hold on an installation. */
  resumeInstallation(reference: string, note?: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/resume`, {
      json: { note: note ?? null },
    });
  }

  /* -------- installation sub-engineers (shared district roster) -------- */

  listInstallationSubEngineers(reference: string): Promise<SubEngineer[]> {
    return this.request('GET', `/admin/installations/${reference}/sub-engineers`);
  }

  installationSubEngineerSuggestions(reference: string): Promise<RosterContact[]> {
    return this.request(
      'GET',
      `/admin/installations/${reference}/sub-engineer-suggestions`,
    );
  }

  addInstallationSubEngineer(
    reference: string,
    body: { roster_id?: number; name?: string; phone?: string; location?: string },
  ): Promise<SubEngineer> {
    return this.request('POST', `/admin/installations/${reference}/sub-engineers`, {
      json: body,
    });
  }

  updateInstallationSubEngineerFee(
    reference: string,
    subId: number,
    feeInr: number,
  ): Promise<SubEngineer> {
    return this.request(
      'PATCH',
      `/admin/installations/${reference}/sub-engineers/${subId}`,
      { json: { fee_inr: feeInr } },
    );
  }

  removeInstallationSubEngineer(reference: string, subId: number): Promise<void> {
    return this.request(
      'DELETE',
      `/admin/installations/${reference}/sub-engineers/${subId}`,
    );
  }

  /** Generate the off-field signing link to send a sub-engineer manually. */
  installationFieldSignLink(reference: string): Promise<FieldSignLink> {
    return this.request('POST', `/admin/installations/${reference}/field-sign-link`);
  }

  /** Begin a new on-site work attempt. */
  startInstallationAttempt(reference: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/attempts`);
  }

  /** End the given open work attempt. */
  endInstallationAttempt(reference: string, attemptId: number): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/attempts/${attemptId}/end`);
  }

  closeInstallation(reference: string): Promise<InstallationDetail> {
    return this.request('POST', `/admin/installations/${reference}/close`);
  }

  updateInstallationInvoice(
    reference: string,
    invoiceNumber: string,
  ): Promise<InstallationDetail> {
    return this.request('PATCH', `/admin/installations/${reference}/invoice`, {
      json: { invoice_number: invoiceNumber },
    });
  }

  /**
   * Attach one or more invoice documents. Appends to what's already there —
   * it does not replace. Repeated `files` parts bind to List[UploadFile].
   */
  uploadInstallationInvoiceDocuments(
    reference: string,
    docs: PickedDocument[],
  ): Promise<InstallationDetail> {
    const form = new FormData();
    for (const doc of docs) {
      form.append('files', {
        uri: doc.uri,
        name: doc.name,
        type: doc.type,
      } as unknown as Blob);
    }
    return this.request('POST', `/admin/installations/${reference}/invoice-documents`, {
      form,
    });
  }

  /** Remove a single invoice document by id. */
  deleteInstallationInvoiceDocumentById(
    reference: string,
    documentId: number,
  ): Promise<InstallationDetail> {
    return this.request(
      'DELETE',
      `/admin/installations/${reference}/invoice-documents/${documentId}`,
    );
  }

  /** Remove ALL invoice documents — the only option for a legacy row with no id. */
  deleteInstallationInvoiceDocument(reference: string): Promise<InstallationDetail> {
    return this.request('DELETE', `/admin/installations/${reference}/invoice-document`);
  }

  signInstallationCustomer(
    reference: string,
    signerName: string,
    signatureUri: string,
  ): Promise<InstallationDetail> {
    const form = new FormData();
    form.append('signer_name', signerName);
    form.append('signature', {
      uri: signatureUri,
      name: 'customer-signature.png',
      type: 'image/png',
    } as unknown as Blob);
    return this.request('POST', `/admin/installations/${reference}/sign-customer`, {
      form,
    });
  }

  /**
   * Engineer countersign — closes the installation. An optional customer
   * photo captured at this final step is bundled in and embedded in the PDF.
   */
  signInstallationEngineer(
    reference: string,
    signatureUri: string,
    photo?: PickedImage,
  ): Promise<InstallationDetail> {
    const form = new FormData();
    form.append('signature', {
      uri: signatureUri,
      name: 'engineer-signature.png',
      type: 'image/png',
    } as unknown as Blob);
    if (photo) this.appendImages(form, 'photo', [photo]);
    return this.request('POST', `/admin/installations/${reference}/sign-engineer`, {
      form,
    });
  }

  getInstallationPdf(reference: string): Promise<PdfLink> {
    return this.request('GET', `/admin/installations/${reference}/pdf`);
  }
}
