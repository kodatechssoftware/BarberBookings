import { expect, test, type Locator, type Page } from "@playwright/test";
import { openAdminArea } from "./admin-navigation";
import type { PublicProposalAppointment } from "../../shared/appointment-requests";
import {
  beautyV2ConsultationCapabilityCodes,
  beautyV2ProfessionalCapabilityCodes,
} from "../../shared/auth";

const location = {
  id: 1, name: "Beauty Studio QA", slug: "beauty-qa", address: "Rua QA", logoUrl: null,
  mapUrl: null, mapEmbedUrl: null, phone: null, email: null, timezone: "Europe/Lisbon",
  isActive: true, isDefault: true, sortOrder: 0,
  createdAt: "2030-01-01T00:00:00.000Z", updatedAt: "2030-01-01T00:00:00.000Z",
};
const services = [
  { id: 11, name: "Manicure", description: "Cuidado completo", price: 2500, duration: 45, isVisible: true, categoryId: null },
  { id: 12, name: "Nail art", description: "Decoração", price: 900, duration: 30, isVisible: true, categoryId: null },
  { id: 13, name: "Pedicure spa", description: "Cuidado e hidratação dos pés", price: 3200, duration: 60, isVisible: true, categoryId: null },
  { id: 14, name: "Design de sobrancelhas", description: "Definição personalizada", price: 1800, duration: 30, isVisible: true, categoryId: null },
  { id: 15, name: "Lifting de pestanas", description: "Curvatura e definição natural", price: 3800, duration: 75, isVisible: true, categoryId: null },
  { id: 16, name: "Limpeza de pele", description: "Tratamento facial completo", price: 4500, duration: 90, isVisible: true, categoryId: null },
  { id: 17, name: "Massagem relaxante", description: "Massagem corporal localizada", price: 3500, duration: 60, isVisible: true, categoryId: null },
  { id: 18, name: "Coloração", description: "Coloração e finalização", price: 5000, duration: 120, isVisible: true, categoryId: null },
];
const professionals = [
  { id: 21, name: "Ana", specialty: "Unhas e pedicure", bio: null, avatar: null, color: "#d6a1ad", isVisible: true, locationCount: 1, serviceIds: [11, 13, 18], allServicesAllowed: false },
  { id: 22, name: "Beatriz", specialty: "Nail art e pestanas", bio: null, avatar: null, color: "#d6a1ad", isVisible: true, locationCount: 1, serviceIds: [12, 15], allServicesAllowed: false },
  { id: 23, name: "Carolina", specialty: "Rosto e bem-estar", bio: null, avatar: null, color: "#d6a1ad", isVisible: true, locationCount: 1, serviceIds: [14, 16, 17], allServicesAllowed: false },
];

const responsiveWidths = [320, 375, 390, 540, 768, 1366, 1440, 1920];

async function expectDialogWithinViewport(dialog: Locator) {
  const issues = await dialog.evaluate(async (element) => {
    const report = new Set<string>();
    for (let frame = 0; frame < 3; frame++) {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const viewport = window.visualViewport;
      const visualTop = viewport?.offsetTop ?? 0;
      if (left < 1 || right > (viewport?.width ?? innerWidth) - 1) report.add(`Dialog outside viewport: ${left}–${right}`);
      if (top < visualTop - 1 || bottom > visualTop + (viewport?.height ?? innerHeight) + 1) report.add(`Dialog outside visible height: ${top}–${bottom}`);
      for (const region of [element, ...element.querySelectorAll("[data-dialog-scroll-area]")]) {
        if (region.scrollWidth > region.clientWidth + 1) report.add(`Horizontal scroll: ${region.scrollWidth} > ${region.clientWidth}`);
      }
      for (const control of element.querySelectorAll("h2, h3, p, button, input, textarea, select")) {
        if (!control.getClientRects().length) continue;
        const bounds = [control.getBoundingClientRect()];
        const textNodes = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
        for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
          if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only")) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          bounds.push(...range.getClientRects());
        }
        for (const rect of bounds) {
          if (rect.left < left - 1 || rect.right > right + 1) report.add(`Clipped: ${control.getAttribute("aria-label") || control.textContent?.trim().slice(0, 60) || control.tagName}`);
        }
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    return [...report];
  });
  expect(issues).toEqual([]);
}

async function setKeyboardViewport(page: Page, height?: number) {
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    if (height === undefined) {
      Reflect.deleteProperty(viewport, "height");
      Reflect.deleteProperty(viewport, "offsetTop");
    } else {
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: 12 },
      });
    }
    viewport.dispatchEvent(new Event("resize"));
  }, height);
}

test("Beauty v2 operational and consultation profiles expose only their approved actions", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const [locationsResponse, barbersResponse] = await Promise.all([
    page.request.get("/api/account/locations"),
    page.request.get("/api/barbers?includeHidden=true"),
  ]);
  const [testLocation] = await locationsResponse.json();
  const [testProfessional] = await barbersResponse.json();
  expect(testLocation).toBeTruthy();
  expect(testProfessional).toBeTruthy();
  expect((await page.request.get("/api/services")).status()).toBe(200);
  expect((await page.request.get("/api/services", {
    headers: { "X-Location-Id": String(testLocation.id) },
  })).status()).toBe(200);
  expect((await page.request.get("/api/services", {
    headers: { "X-Location-Id": "invalid" },
  })).status()).toBe(400);
  expect((await page.request.get("/api/services", {
    headers: { "X-Location-Id": "999999" },
  })).status()).toBe(404);

  const request = {
    id: 744, locationId: testLocation.id, status: "pending", revision: 1,
    customerName: "Cliente Consulta QA", requestedStartTime: "2030-06-02T09:00:00.000Z",
    appointmentId: null, refusalReason: null, createdAt: "2030-06-01T08:00:00.000Z",
    segments: [{
      position: 0, executionStage: 0, serviceId: 11, barberId: testProfessional.id,
      barberName: testProfessional.name, startTime: "2030-06-02T09:00:00.000Z",
      durationMinutes: 45, serviceNameSnapshot: "Manicure", servicePriceCentsSnapshot: 2500,
    }],
    activeProposal: null,
    history: [{
      id: 1, event_type: "request_created", actor_type: "client", actor_name: null,
      from_status: null, to_status: "pending", reason: null, created_at: "2030-06-01T08:00:00.000Z",
    }],
  };
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, multiServiceAppointments: true,
    parallelServiceScheduling: false, notificationDeliveryStatus: true,
    consultationRole: true, teamProfiles: false, googleReviews: false,
    appointmentRequestsAvailable: true,
  } }));
  await page.route("**/api/admin/appointment-requests**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith("/744") ? request : [request] });
  });

  let profile: "professional" | "consultation" = "professional";
  await page.route("**/api/admin/me", (route) => route.fulfill({ json: {
    authorized: true,
    role: profile === "professional" ? "barber" : "admin",
    id: 9701,
    userId: 9701,
    professionalId: profile === "professional" ? testProfessional.id : null,
    name: profile === "professional" ? testProfessional.name : "Consulta QA",
    email: "hidden@example.test",
    access: {
      globalCapabilities: [],
      locationCapabilities: [{
        locationId: testLocation.id,
        capabilities: profile === "professional"
          ? beautyV2ProfessionalCapabilityCodes
          : beautyV2ConsultationCapabilityCodes,
      }],
      presetLabels: [profile === "professional" ? "Profissional" : "Consulta"],
    },
    consultationAssigned: profile === "consultation",
    consultationMode: profile === "consultation",
    consultationLocationIds: profile === "consultation" ? [testLocation.id] : [],
  } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await expect(page.getByRole("button", { name: "Marcação manual" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ausência" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pedidos" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Custos internos" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Relatórios" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Funcionalidades" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("beauty-v2-professional-mobile.png"), fullPage: true });

  profile = "consultation";
  await page.reload();
  await expect(page.getByTestId("consultation-mode-badge")).toBeVisible();
  await expect(page.getByRole("button", { name: "Marcação manual" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ausência" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Pedidos" }).click();
  await page.getByRole("button", { name: "Ver detalhe" }).click();
  const detail = page.getByRole("dialog", { name: "Pedido de marcação" });
  await expect(detail).toContainText("Cliente Consulta QA");
  await expect(detail.getByRole("button", { name: "Aprovar horário pedido" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Confirmar horário acordado" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Enviar proposta" })).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Recusar" })).toHaveCount(0);
  await expect(detail).not.toContainText("hidden@example.test");
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: "Marcações", exact: true }).click();
  await expect(page.getByRole("button", { name: /Marcação manual/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Editar|Reagendar|Cancelar|Concluir|Falta/i })).toHaveCount(0);

  await page.getByRole("tab", { name: "Equipa", exact: true }).click();
  await expect(page.getByRole("button", { name: /Adicionar (barbeiro|profissional)/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Editar$/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Remover|Eliminar|Dar acesso/i })).toHaveCount(0);

  await page.getByRole("tab", { name: "Serviços", exact: true }).click();
  await expect(page.getByRole("button", { name: /Adicionar serviço/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Editar$/i })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: /Editar serviço/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Remover|Ocultar|Ativar|Desativar/i })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("beauty-v2-consultation-services-mobile.png"), fullPage: true });

  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("beauty-v2-consultation-services-desktop.png"), fullPage: true });
  await page.getByRole("tab", { name: "Pedidos", exact: true }).click();
  await page.getByRole("button", { name: "Ver detalhe" }).click();
  const desktopDetail = page.getByRole("dialog", { name: "Pedido de marcação" });
  expect(await desktopDetail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("beauty-v2-consultation-desktop.png"), fullPage: true });
});

test.beforeEach(async ({ page }) => {
  await page.route("**/api/admin/request-notifications**", (route) => route.fulfill({
    json: { items: [], unreadCount: 0, pendingDecisionCount: 0 },
  }));
});

async function contrastRatio(locator: ReturnType<Page["locator"]>) {
  return locator.evaluate((element) => {
    const parse = (value: string) => {
      const match = value.match(/rgba?\((\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:[,\s/]+(\d+(?:\.\d+)?))?\)/);
      if (!match) throw new Error(`Unsupported computed color: ${value}`);
      return { red: Number(match[1]), green: Number(match[2]), blue: Number(match[3]), alpha: match[4] === undefined ? 1 : Number(match[4]) };
    };
    const foreground = parse(getComputedStyle(element).color);
    let background = { red: 255, green: 255, blue: 255, alpha: 1 };
    let current: Element | null = element;
    while (current) {
      const candidate = parse(getComputedStyle(current).backgroundColor);
      if (candidate.alpha > 0.98) {
        background = candidate;
        break;
      }
      current = current.parentElement;
    }
    const channel = (value: number) => {
      const normalized = value / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: typeof background) => 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
    const light = Math.max(luminance(foreground), luminance(background));
    const dark = Math.min(luminance(foreground), luminance(background));
    return (light + 0.05) / (dark + 0.05);
  });
}

async function mockBeautyV2(page: Page) {
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: { enabled: true, appointmentRequests: true, multiServiceAppointments: true, parallelServiceScheduling: true } }));
  await page.route("**/api/locations", (route) => route.fulfill({ json: [location] }));
  await page.route("**/api/services", (route) => route.fulfill({ json: services }));
  await page.route("**/api/barbers?avatarMode=reference", (route) => route.fulfill({ json: professionals }));
  await page.route("**/api/public-booking-window**", (route) => route.fulfill({ json: { enabled: false, today: "2030-06-01", maxDate: "2030-07-31", openDay: 1 } }));
  await page.route("**/api/appointment-requests/availability", async (route) => {
    const body = route.request().postDataJSON() as {
      date: string;
      executionMode: "sequential" | "parallel";
      services: Array<{ serviceId: number; barberId: number }>;
    };
    let elapsed = 0;
    const segments = body.services.map((selection, position) => {
      const service = services.find((item) => item.id === selection.serviceId)!;
      const startOffsetMinutes = body.executionMode === "parallel" ? 0 : elapsed;
      if (body.executionMode === "sequential") elapsed += service.duration;
      return {
        position,
        executionStage: body.executionMode === "parallel" ? 0 : position,
        serviceId: service.id,
        barberId: selection.barberId,
        durationMinutes: service.duration,
        serviceName: service.name,
        priceCents: service.price,
        startOffsetMinutes,
      };
    });
    const sequentialDurationMinutes = segments.reduce((total, segment) => total + segment.durationMinutes, 0);
    const parallelDurationMinutes = Math.max(...segments.map((segment) => segment.durationMinutes));
    await route.fulfill({ json: {
      date: body.date, timeZone: "Europe/Lisbon", starts: ["09:00", "10:30", "12:00", "14:00", "15:30", "17:00"].map((time) => `${body.date}T${time}:00.000Z`),
      executionMode: body.executionMode,
      parallelEligible: segments.length > 1,
      sequentialDurationMinutes,
      parallelDurationMinutes,
      durationMinutes: body.executionMode === "parallel" ? parallelDurationMinutes : sequentialDurationMinutes,
      totalPriceCents: segments.reduce((total, segment) => total + segment.priceCents, 0),
      segments,
    } });
  });
}

const testReceipt = { token: "A".repeat(43), reference: "ABCD123456789012", expiresAt: "2031-06-01T00:00:00Z" };
function mockSubmittedRequest(body: { services: Array<{ serviceId: number; barberId: number }>; startTime: string; segmentStarts?: string[] }, id = 44) {
  return { id, locationId: 1, status: "pending", segments: body.services.map((selected, index) => {
    const service = services.find(item => item.id === selected.serviceId)!;
    return { serviceNameSnapshot: service.name, barberName: professionals.find(item => item.id === selected.barberId)!.name,
      barberId: selected.barberId, startTime: body.segmentStarts?.[index] ?? body.startTime,
      durationMinutes: service.duration, servicePriceCentsSnapshot: service.price, executionStage: 0 };
  }) };
}

test("Beauty v2 public flow submits a multi-service request without claiming confirmation on desktop and mobile", async ({ page }) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  const submitted: unknown[] = [];
  await page.route("**/api/appointment-requests", async (route) => {
    if (route.request().url().endsWith("/availability")) return route.fallback();
    submitted.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { request: mockSubmittedRequest(route.request().postDataJSON()), receipt: testReceipt, reused: false } });
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 540, height: 900 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/booking");
    await expect(page.getByTestId("beauty-v2-booking")).toBeVisible();
    await page.getByRole("button", { name: /Manicure/ }).click();
    await page.getByRole("button", { name: /Nail art/ }).click();
    await page.getByRole("combobox").nth(0).click();
    await page.getByRole("option", { name: "Ana" }).click();
    await page.getByRole("combobox").nth(1).click();
    await page.getByRole("option", { name: "Beatriz" }).click();
    await expect(page.getByRole("radio", { name: /Consecutivos/ })).toBeChecked();
    await expect(page.getByRole("radio", { name: /Em horários separados/ })).toHaveCount(0);
    await expect(page.getByText("Duração prevista: 1 h 15 min")).toBeVisible();
    await page.getByRole("button", { name: /10:00/ }).click();
    const schedule = page.getByTestId("appointment-service-schedule");
    await expect(schedule).toContainText("Serviços consecutivos");
    await expect(schedule).not.toContainText("Intervalos livres");
    const parallelChoice = page.getByRole("radio", { name: /Em simultâneo/ });
    await expect(parallelChoice).toBeVisible();
    await parallelChoice.click();
    await expect(page.getByText("Duração prevista: 45 min")).toBeVisible();
    await expect(page.getByTestId("parallel-service-plan").getByText("Ao mesmo tempo", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /10:00/ }).click();
    await expect(schedule).toContainText("Em simultâneo");
    await expect(schedule).not.toContainText("1 h 15 min");
    await page.getByLabel("Nome *").fill("Cliente QA");
    await page.getByLabel("Telemóvel *").fill("912345678");
    await expect(page.getByRole("checkbox", {name:/WhatsApp/})).toHaveCount(0);
    const notify = page.getByRole("button", { name: "Enviar pedido e receber notificações" });
    const silent = page.getByRole("button", { name: "Enviar pedido sem WhatsApp/SMS" });
    await expect(silent).toBeVisible();
    await expect(notify).toBeVisible();
    if (process.env.AUDIT_EVIDENCE_DIR) {
      await silent.evaluate(el=>{el.scrollIntoView({block:"end",behavior:"instant"});window.scrollBy({top:24,behavior:"instant"});});
      await page.screenshot({path:process.env.AUDIT_EVIDENCE_DIR+"/pedido-"+viewport.width+".png",animations:"disabled"});
    }
    await (viewport.width > 1000 ? notify : silent).click();
    await expect(page.getByRole("heading", { name: "Pedido enviado com sucesso!" })).toBeVisible();
    await expect(page.getByText(/só ficará confirmada depois de o pedido ser aprovado/i)).toBeVisible();
    await expect(page.getByText(/receberá uma atualização/i)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Resumo do pedido submetido" })).toContainText(testReceipt.reference);
    await expect(page.getByRole("region", { name: "Resumo do pedido submetido" })).toContainText("34,00");
    await expect(page.getByRole("region", { name: "Resumo do pedido submetido" })).toContainText("1 de junho de 2030");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
  }
  expect(submitted).toHaveLength(4);
  expect(submitted[0]).toMatchObject({
    executionMode: "parallel",
    whatsappOptIn: false, smsOptIn: false,
    services: [{ serviceId: 11, barberId: 21 }, { serviceId: 12, barberId: 22 }],
  });
  expect(submitted[1]).toMatchObject({ whatsappOptIn: false, smsOptIn: false });
  expect(submitted[2]).toMatchObject({ whatsappOptIn: true, smsOptIn: true });
  expect(submitted[3]).toMatchObject({ whatsappOptIn: true, smsOptIn: true });
  await page.getByRole("button", { name: "Guardar neste dispositivo" }).click();
  await expect(page.getByRole("button", { name: "Consulta guardada" })).toBeVisible();
  await page.route("**/api/appointment-receipts/inspect", async route => {
    expect(route.request().postDataJSON()).toEqual({ token: testReceipt.token });
    await route.fulfill({json: { reference: testReceipt.reference, status: "pending", location: {name: location.name, address: location.address, timeZone: location.timezone}, startTime: "2030-06-01T09:00:00Z", services: [{name:"Manicure", professionalName:"Ana", startTime:"2030-06-01T09:00:00Z", durationMinutes:45, priceCents:2500}], proposalExpiresAt:null }});
  });
  await page.goto("/");
  await page.getByRole("link", {name: "Consultar marcação", exact: true}).first().click();
  await page.getByRole("button", {name:"Consultar marcação guardada"}).click();
  await expect(page.getByRole("heading", { name: "Comprovativo do pedido de marcação" })).toBeVisible();
  await expect(page).toHaveURL(/\/consultar-marcacao$/);
  await page.getByRole("button", {name:"Esquecer neste dispositivo"}).click();
  await page.goto("/");
  await page.goto("/consultar-marcacao");
  await expect(page.getByRole("button", {name:"Consultar marcação guardada"})).toHaveCount(0);
});

test("Beauty keeps staggered starts inside the parallel booking mode", async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  let enablePartial = false;
  let enableSameStart = true;
  const submitted: unknown[] = [];
  const first = "2030-06-01T09:00:00.000Z";
  const second = "2030-06-01T09:15:00.000Z";
  await page.route("**/api/appointment-requests/availability", async (route) => {
    const { executionMode } = route.request().postDataJSON();
    const segments = [
      { position: 0, serviceId: 11, barberId: 21, serviceName: "Manicure", priceCents: 2500, durationMinutes: 45 },
      { position: 1, serviceId: 12, barberId: 22, serviceName: "Nail art", priceCents: 900, durationMinutes: 30 },
    ].map((segment) => ({
      ...segment, executionStage: executionMode === "sequential" ? segment.position : 0,
      startOffsetMinutes: executionMode === "sequential" && segment.position === 1 ? 45 : 0,
    }));
    await route.fulfill({ json: {
      date: "2030-06-01", timeZone: "Europe/Lisbon", starts: executionMode === "partial" ? [] : [first],
      parallelEligible: enableSameStart, partialEligible: enablePartial, separatedEligible: true,
      ...(executionMode === "partial" ? { partialOverlap: true, segmentStarts: [[first], [first, second, "2030-06-01T09:45:00.000Z"]] } : {}),
      executionMode, sequentialDurationMinutes: 75, parallelDurationMinutes: 45,
      durationMinutes: executionMode === "sequential" ? 75 : 45, totalPriceCents: 3400, segments,
    } });
  });
  await page.route("**/api/appointment-requests", async (route) => {
    submitted.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { request: mockSubmittedRequest(route.request().postDataJSON(), 45), reused: false } });
  });
  for (const { width, partial, sameStart } of [
    { width: 390, partial: false, sameStart: true },
    { width: 390, partial: true, sameStart: true },
    { width: 1366, partial: true, sameStart: true },
    { width: 390, partial: true, sameStart: false },
  ]) {
    enablePartial = partial;
    enableSameStart = sameStart;
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/booking");
    await page.getByRole("button", { name: /Manicure/ }).click();
    await page.getByRole("button", { name: /Nail art/ }).click();
    await page.getByRole("combobox").nth(0).click();
    await page.getByRole("option", { name: "Ana" }).click();
    await page.getByRole("combobox").nth(1).click();
    await page.getByRole("option", { name: "Beatriz" }).click();
    const modes = page.getByRole("radio");
    await expect(modes).toHaveCount(3);
    await page.getByRole("radio", { name: /Em simultâneo/ }).click();
    const differentStarts = page.getByRole("checkbox", { name: /Escolher inícios diferentes/ });
    if (!partial || !sameStart) await expect(differentStarts).toHaveCount(0);
    if (!partial) continue;
    if (sameStart) await differentStarts.check();
    const times = page.getByTestId("separated-service-times");
    await times.getByLabel("Manicure · Ana").selectOption(first);
    const secondSelect = times.getByLabel("Nail art · Beatriz");
    await expect(secondSelect.locator("option")).toHaveCount(2);
    await secondSelect.selectOption(second);
    const schedule = times.getByTestId("appointment-service-schedule");
    await expect(schedule).toContainText("Duração da marcação: 45 min");
    await expect(schedule).toContainText("10:00–10:45");
    await expect(schedule).toContainText("10:15–10:45");
    await expect(schedule).toContainText("34,00");
    if (sameStart) await times.screenshot({ path: testInfo.outputPath(`beauty-partial-booking-${width}.png`) });
    await page.getByLabel("Nome *").fill("Cliente QA");
    await page.getByLabel("Telemóvel *").fill("912345678");
    await page.getByRole("button", { name: "Enviar pedido sem WhatsApp/SMS" }).click();
    await expect(page.getByRole("heading", { name: "Pedido enviado com sucesso!" })).toBeVisible();
  }
  expect(submitted).toHaveLength(3);
  for (const request of submitted) {
    expect(request).toMatchObject({ executionMode: "partial", startTime: first, segmentStarts: [first, second] });
  }
});

test("public multi-service rescheduling moves the complete parallel plan on desktop and mobile", async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  const token = "multi-reschedule-qa";
  const appointment = {
    id: 901,
    locationId: 1,
    locationName: "Beauty Studio QA",
    locationAddress: "Rua QA",
    locationTimeZone: "Europe/Lisbon",
    barberId: 21,
    serviceId: 11,
    startTime: "2030-06-10T09:00:00.000Z",
    status: "booked",
    customerName: "Cliente QA",
    depositRequired: false,
    depositReason: null,
    cancellationPolicyHours: 4,
    isLateCancellation: false,
    barberName: "Ana",
    serviceName: "Manicure + Pedicure spa",
    duration: 60,
    price: 5700,
    extras: [],
    totalPrice: 5700,
    manualOutsideHours: false,
    rescheduleRevision: 3,
    requiresAssistedReschedule: false,
    supportsMultiServiceReschedule: true,
    serviceSegments: [
      {
        id: 9101, appointmentId: 901, position: 0, executionStage: 0,
        serviceId: 11, barberId: 21, barberName: "Ana", startTime: "2030-06-10T09:00:00.000Z",
        durationMinutes: 45, bufferBeforeMinutesSnapshot: 5, bufferAfterMinutesSnapshot: 5,
        serviceNameSnapshot: "Manicure", servicePriceCentsSnapshot: 2500,
      },
      {
        id: 9102, appointmentId: 901, position: 1, executionStage: 0,
        serviceId: 13, barberId: 23, barberName: "Carolina", startTime: "2030-06-10T09:00:00.000Z",
        durationMinutes: 60, bufferBeforeMinutesSnapshot: 10, bufferAfterMinutesSnapshot: 10,
        serviceNameSnapshot: "Pedicure spa", servicePriceCentsSnapshot: 3200,
      },
    ],
  };
  await page.route(`**/api/appointments/token/${token}`, (route) => route.fulfill({ json: appointment }));
  const availabilityRequests: unknown[] = [];
  const mutationRequests: unknown[] = [];
  await page.route(`**/api/appointments/reschedule/${token}/availability`, async (route) => {
    const body = route.request().postDataJSON();
    availabilityRequests.push(body);
    await route.fulfill({ json: {
      date: body.date,
      timeZone: "Europe/Lisbon",
      starts: [`${body.date}T14:00:00.000Z`, `${body.date}T16:00:00.000Z`],
      durationMinutes: 60,
      totalPriceCents: 5700,
      segments: [
        { position: 0, executionStage: 0, serviceId: 11, barberId: 21, startOffsetMinutes: 0, durationMinutes: 45, serviceName: "Manicure", priceCents: 2500 },
        { position: 1, executionStage: 0, serviceId: 13, barberId: 23, startOffsetMinutes: 0, durationMinutes: 60, serviceName: "Pedicure spa", priceCents: 3200 },
      ],
    } });
  });
  await page.route(`**/api/appointments/reschedule/${token}`, async (route) => {
    const body = route.request().postDataJSON();
    mutationRequests.push(body);
    await route.fulfill({ json: { ...appointment, startTime: body.startTime, rescheduleRevision: 4 } });
  });

  for (const viewport of [
    { name: "mobile", width: 390, height: 844 },
    { name: "desktop", width: 1366, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/reschedule/${token}`);
    const plan = page.getByTestId("multi-service-reschedule-plan");
    await expect(plan).toContainText("Marcação completa");
    await expect(plan).toContainText("Em simultâneo");
    await expect(plan).toContainText("Manicure · Ana · 45 min");
    await expect(plan).toContainText("Pedicure spa · Carolina · 1h");
    await expect(page.getByRole("button", { name: "15:00h" })).toBeVisible();
    await page.getByRole("button", { name: "15:00h" }).click();
    await page.getByRole("button", { name: /Confirmar nova data/i }).click();
    await expect(page.getByRole("heading", { name: /reagendada/i })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`multi-service-reschedule-${viewport.name}.png`), fullPage: true });
  }
  expect(availabilityRequests).toHaveLength(2);
  expect(availabilityRequests).toEqual([
    { date: "2030-06-10", expectedRevision: 3 },
    { date: "2030-06-10", expectedRevision: 3 },
  ]);
  expect(mutationRequests).toHaveLength(2);
  expect(mutationRequests).toEqual([
    { startTime: "2030-06-10T14:00:00.000Z", expectedRevision: 3 },
    { startTime: "2030-06-10T14:00:00.000Z", expectedRevision: 3 },
  ]);
});

test("Beauty v2 booking keeps Beauty contrast, hierarchy and selection states on desktop and mobile", async ({ page }) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);

  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/booking");

    await expect(page.getByRole("heading", { name: "Serviços" })).toBeVisible();
    await expect(page.getByText("Escolha um serviço", { exact: true }).last()).toBeVisible();
    await expect(page.locator(".beauty-v2-calendar-caption")).toBeHidden();
    await expect(page.locator("label[for=request-name]")).toBeHidden();

    const serviceName = page.getByRole("button", { name: /Manicure/ }).locator("strong");
    expect(await contrastRatio(serviceName)).toBeGreaterThanOrEqual(4.5);

    await page.getByRole("button", { name: /Manicure/ }).focus();
    await expect(page.getByRole("button", { name: /Manicure/ })).toBeFocused();
    await page.getByRole("button", { name: /Manicure/ }).click();
    await expect(page.getByText(/Indique quem deverá realizar cada serviço/)).toBeVisible();
    await page.getByRole("combobox", { name: "Profissional para Manicure" }).click();
    await page.getByRole("option", { name: "Ana" }).click();
    await expect(page.locator(".beauty-v2-calendar-caption")).toBeVisible();
    await expect(page.locator(".booking-calendar-day-selected")).toHaveCount(1);
    await expect(page.locator(".booking-calendar-day-disabled").first()).toBeVisible();
    expect(await contrastRatio(page.locator(".beauty-v2-calendar-caption"))).toBeGreaterThanOrEqual(4.5);

    const availableSlot = page.locator(".booking-time-slot-available").first();
    await expect(availableSlot).toBeVisible();
    expect(await contrastRatio(availableSlot)).toBeGreaterThanOrEqual(4.5);
    await availableSlot.click();
    await expect(page.locator("label[for=request-name]")).toBeVisible();
    expect(await contrastRatio(page.locator("label[for=request-name]"))).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(page.getByRole("button", { name: "Enviar pedido sem WhatsApp/SMS" }))).toBeGreaterThanOrEqual(4.5);
    const selectedSlot = page.locator(".booking-time-slot-selected");
    await expect(selectedSlot).toHaveAttribute("aria-pressed", "true");
    expect(await contrastRatio(selectedSlot)).toBeGreaterThanOrEqual(4.5);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("Beauty v2 booking exposes loading, empty and error availability states", async ({ page }) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  await page.unroute("**/api/appointment-requests/availability");

  let releaseAvailability: () => void = () => undefined;
  const availabilityGate = new Promise<void>((resolve) => { releaseAvailability = resolve; });
  await page.route("**/api/appointment-requests/availability", async (route) => {
    const body = route.request().postDataJSON() as { date: string };
    await availabilityGate;
    await route.fulfill({ json: {
      date: body.date,
      timeZone: "Europe/Lisbon",
      starts: [],
      durationMinutes: 45,
      totalPriceCents: 2500,
      segments: [],
    } });
  });

  await page.goto("/booking");
  await page.getByRole("button", { name: /Manicure/ }).click();
  await page.getByRole("combobox", { name: "Profissional para Manicure" }).click();
  await page.getByRole("option", { name: "Ana" }).click();
  await expect(page.getByText("A consultar os horários disponíveis...")).toBeVisible();
  releaseAvailability();
  await expect(page.getByText("Sem horários disponíveis")).toBeVisible();

  await page.unroute("**/api/appointment-requests/availability");
  await page.route("**/api/appointment-requests/availability", (route) => route.fulfill({ status: 503, json: { message: "Unavailable" } }));
  await page.locator(".booking-calendar-day").filter({ hasText: /^2$/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Não foi possível consultar os horários" })).toBeVisible();
});

test("Beauty keeps the explicitly selected day when availability replies arrive out of order", async ({ page }) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  await page.unroute("**/api/appointment-requests/availability");
  let release!: () => void;
  const gate = new Promise<void>(resolve => {release=resolve;});
  let firstDate = "";
  await page.route("**/api/appointment-requests/availability", async route => {
    const {date} = route.request().postDataJSON();
    if (!firstDate) firstDate=date;
    if (date === firstDate) await gate;
    await route.fulfill({json:{date,timeZone:"Europe/Lisbon",starts:[],durationMinutes:45,totalPriceCents:2500,segments:[]}}).catch(()=>undefined);
  });
  try {
    await page.goto("/booking");
    await page.getByRole("button",{name:/Manicure/}).click();
    await page.getByRole("combobox",{name:"Profissional para Manicure"}).click();
    await page.getByRole("option",{name:"Ana"}).click();
    await expect.poll(()=>firstDate).not.toBe("");
    const nextDay=page.locator("button.booking-calendar-day:not(.booking-calendar-day-selected):not(.booking-calendar-day-outside):not(:disabled)").first();
    const label=await nextDay.innerText();
    await nextDay.click();
    await expect(page.getByText("Sem horários disponíveis")).toBeVisible();
    release();
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".booking-calendar-day-selected")).toHaveText(label);
    await expect(page.getByText("Sem horários disponíveis")).toBeVisible();
  } finally {release();}
});

test("home call to action follows the effective request or immediate-confirmation flow", async ({ page }) => {
  await mockBeautyV2(page);
  await page.goto("/");
  const requestAction = page.getByRole("link", { name: "Pedir marcação", exact: true });
  await expect(requestAction).toBeVisible();
  for(const width of [390,1440]) {
    await page.setViewportSize({width,height:900});
    const colors = await requestAction.evaluate(element=>({foreground:getComputedStyle(element).color,gradient:getComputedStyle(element).backgroundImage}));
    expect(colors.foreground).toBe("rgb(255, 255, 255)");
    expect(colors.gradient).toContain("rgb(157, 66, 93)");
    expect(colors.gradient).toContain("rgb(135, 55, 78)");
    expect(await contrastRatio(page.getByRole("link",{name:"Consultar marcação",exact:true}))).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(page.locator(".home-service-card p.text-primary").first())).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(page.locator(".home-service-card a.text-primary").first())).toBeGreaterThanOrEqual(4.5);
  }
  await requestAction.click();
  await expect(page.getByRole("heading", { name: "Faça o seu pedido de marcação" })).toBeVisible();

  await page.unroute("**/api/beauty-v2/features");
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true,
    appointmentRequests: false,
    multiServiceAppointments: false,
    appointmentRequestsAvailable: false,
  } }));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Marcar agora", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pedir marcação", exact: true })).toHaveCount(0);
});

test("proposal response keeps the token in the URL fragment and communicates each state accurately", async ({ page }) => {
  const token = "a".repeat(43);
  let accepted = false;
  await page.route("**/api/appointment-request-proposals/inspect", (route) => route.fulfill({ json: accepted ? {
    status: "accepted",
    appointment: {
      status: "booked", startTime: "2030-06-02T09:00:00.000Z", timeZone: "Europe/Lisbon",
      scheduleChanged: false, detailsChanged: false,
      services: [{ name: "Manicure", professionalName: "Ana", startTime: "2030-06-02T09:00:00.000Z", durationMinutes: 45, executionStage: 0 }],
    },
  } : {
    status: "active", requestStatus: "proposed", canRespond: true, proposedStartTime: "2030-06-02T09:00:00.000Z",
    expiresAt: "2030-06-03T09:00:00.000Z", services: [{ position: 0, name: "Manicure", durationMinutes: 45, priceCents: 2500 }],
  } }));
  await page.route("**/api/appointment-request-proposals/respond", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ token, decision: "accept" });
    accepted = true;
    await route.fulfill({ json: { decision: "accepted", reused: false } });
  });
  await page.goto(`/appointment-request/proposal#token=${token}`);
  expect(page.url()).toContain(`#token=${token}`);
  await expect(page.getByRole("heading", { name: "Proposta de novo horário" })).toBeVisible();
  await expect(page.getByText(/a marcação só fica confirmada se o horário continuar disponível/i)).toBeVisible();
  await page.getByRole("button", { name: "Aceitar novo horário" }).click();
  await expect(page.getByRole("heading", { name: "Marcação confirmada" })).toBeVisible();
  await expect(page.getByTestId("proposal-current-appointment")).toContainText(/Ana/);
  await expect(page.getByRole("button", { name: /Aceitar novo/i })).toHaveCount(0);
  await expect(page.getByText(/a sua marcação ficou confirmada/i)).toBeVisible();
  await expect(page.getByText(/receberá os detalhes/i)).toHaveCount(0);
  expect(accepted).toBe(true);
});

test("proposal response refreshes unavailable, expired and replaced states without false confirmation", async ({ page }) => {
  const token = "b".repeat(43);
  let status = "active";
  let requestStatus = "proposed";
  await page.route("**/api/appointment-request-proposals/inspect", (route) => route.fulfill({ json: {
    status, requestStatus, canRespond: status === "active", proposedStartTime: "2030-06-02T09:00:00.000Z",
    expiresAt: "2030-06-03T09:00:00.000Z",
    services: [{ position: 0, executionStage: 0, name: "Manicure", durationMinutes: 45, priceCents: 2500 }],
  } }));
  await page.route("**/api/appointment-request-proposals/respond", async (route) => {
    status = "unavailable";
    requestStatus = "pending";
    await route.fulfill({ status: 409, json: {
      code: "APPOINTMENT_REQUEST_TIME_UNAVAILABLE",
      message: "internal conflict detail",
    } });
  });
  await page.goto(`/appointment-request/proposal#token=${token}`);
  await page.getByRole("button", { name: /Aceitar novo/i }).click();
  await expect(page.getByRole("status").filter({ hasText: /foi criada qualquer/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /confirmada/i })).toHaveCount(0);
  await expect(page.getByText(/internal conflict detail/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Aceitar novo/i })).toBeDisabled();

  for (const inactiveStatus of ["expired", "replaced", "rejected"]) {
    status = inactiveStatus;
    requestStatus = "pending";
    await page.reload();
    await expect(page.getByText(inactiveStatus === "expired"
      ? /proposta expirou/i
      : inactiveStatus === "replaced"
        ? /foi substitu/i
        : /foi recusada/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Aceitar novo/i })).toBeDisabled();
  }
});

test("an accepted proposal never claims confirmation for a late cancellation or missing appointment", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const token = "c".repeat(43);
  const startTime = "2030-06-02T09:00:00.000Z";
  let appointment: PublicProposalAppointment | null = {
    status: "late_cancelled", startTime, timeZone: "Europe/Lisbon", scheduleChanged: true, detailsChanged: true,
    services: [{ name: "Manicure", professionalName: "Ana", startTime, durationMinutes: 45, executionStage: 0 }],
  };
  await page.route("**/api/appointment-request-proposals/inspect", (route) => route.fulfill({ json: {
    status: "accepted", appointment,
  } }));
  await page.goto(`/appointment-request/proposal#token=${token}`);
  await expect(page.getByRole("heading", { name: "Marcação cancelada" })).toBeVisible();
  await expect(page.getByText(/horário deixou de estar reservado/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Aceitar novo horário|Não aceitar este horário/i })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /confirmada|reagendada|atualizada/i })).toHaveCount(0);

  appointment = null;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Estado da marcação indisponível" })).toBeVisible();
  await expect(page.getByTestId("proposal-current-appointment")).toHaveCount(0);
});

test("invalid proposal links and submit failures use safe public copy", async ({ page }) => {
  await page.goto("/appointment-request/proposal");
  await expect(page.getByRole("heading", { name: "Ligação indisponível" })).toBeVisible();
  await expect(page.getByText(/não é válida, expirou ou já não está disponível/i)).toBeVisible();

  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  await mockBeautyV2(page);
  await page.route("**/api/appointment-requests", (route) => route.fulfill({
    status: 500,
    json: { code: "INTERNAL_ERROR", message: "database relation and private details" },
  }));
  await page.goto("/booking");
  await page.getByRole("button", { name: /Manicure/ }).click();
  await page.getByRole("combobox", { name: "Profissional para Manicure" }).click();
  await page.getByRole("option", { name: "Ana" }).click();
  await page.locator(".booking-time-slot-available").first().click();
  await page.getByLabel("Nome *").fill("Cliente QA");
  await page.getByLabel("Telemóvel *").fill("912345678");
  await page.getByRole("button", { name: "Enviar pedido sem WhatsApp/SMS" }).click();
  await expect(page.getByText("Não foi possível enviar o pedido")).toBeVisible();
  await expect(page.getByText("Verifique os dados e tente novamente.")).toBeVisible();
  await expect(page.getByText(/database relation/i)).toHaveCount(0);

  await page.unroute("**/api/appointment-requests");
  await page.route("**/api/appointment-requests", (route) => route.fulfill({
    status: 409,
    json: { code: "MULTI_SERVICE_APPOINTMENT_CONFLICT", message: "internal provider wording" },
  }));
  await page.getByRole("button", { name: "Enviar pedido sem WhatsApp/SMS" }).click();
  await expect(page.getByText("Um dos profissionais já tem uma marcação neste período. Escolha outro horário.", { exact: true })).toBeVisible();
  await expect(page.getByText(/internal provider wording/i)).toHaveCount(0);
});

test("authorized Admin can review and approve a request from the location-scoped inbox", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: { enabled: true, appointmentRequests: true, multiServiceAppointments: true } }));
  const request = {
    id: 44, locationId: 1, status: "pending", revision: 1, customerName: "Cliente QA", reference: testReceipt.reference,
    customerPhone: "+351912345678", customerEmail: "qa@example.test",
    requestedStartTime: "2030-06-02T09:00:00.000Z", appointmentId: null, refusalReason: null,
    createdAt: "2030-06-01T08:00:00.000Z", activeProposal: null,
    segments: [
      { position: 0, executionStage: 0, serviceId: 11, barberId: 21, barberName: "Mariana Silva", startTime: "2030-06-02T09:00:00.000Z", durationMinutes: 45, serviceNameSnapshot: "Manicure", servicePriceCentsSnapshot: 2500 },
      { position: 1, executionStage: 0, serviceId: 12, barberId: 22, barberName: "Beatriz Costa", startTime: "2030-06-02T09:00:00.000Z", durationMinutes: 30, serviceNameSnapshot: "Nail art", servicePriceCentsSnapshot: 900 },
    ],
    history: [{ id: 1, event_type: "request_created", actor_type: "client", actor_name: null, from_status: null, to_status: "pending", reason: null, created_at: "2030-06-01T08:00:00.000Z" }],
  };
  let currentRequest = request;
  let approvalCount = 0;
  let rejectedProposalCount = 0;
  let proposedStartTime: string | null = null;
  const proposalAvailabilityDates: string[] = [];
  await page.route("**/api/admin/appointment-requests**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname.endsWith("/proposal-availability")) {
      const body = route.request().postDataJSON() as { date: string };
      proposalAvailabilityDates.push(body.date);
      if (body.date === "2030-06-05") {
        return route.fulfill({ status: 503, json: { message: "Não foi possível consultar a disponibilidade." } });
      }
      const starts = body.date === "2030-06-04"
        ? []
        : body.date === "2030-06-03"
          ? ["2030-06-03T09:00:00.000Z", "2030-06-03T10:30:00.000Z"]
          : ["2030-06-02T09:00:00.000Z"];
      return route.fulfill({ json: {
        date: body.date,
        timeZone: "Europe/Lisbon",
        starts,
        durationMinutes: 45,
        totalPriceCents: 3400,
        segments: [
          { position: 0, executionStage: 0, serviceId: 11, barberId: 21, barberName: "Mariana Silva", startOffsetMinutes: 0, durationMinutes: 45, serviceName: "Manicure", priceCents: 2500 },
          { position: 1, executionStage: 0, serviceId: 12, barberId: 22, barberName: "Beatriz Costa", startOffsetMinutes: 0, durationMinutes: 30, serviceName: "Nail art", priceCents: 900 },
        ],
      } });
    }
    if (route.request().method() === "POST" && url.pathname.endsWith("/propose")) {
      rejectedProposalCount += 1;
      proposedStartTime = (route.request().postDataJSON() as { startTime: string }).startTime;
      return route.fulfill({
        status: 409,
        json: {
          code: "APPOINTMENT_REQUEST_TIME_UNAVAILABLE",
          message: "O horário proposto não está disponível para todos os profissionais. Escolha outro horário.",
        },
      });
    }
    if (route.request().method() === "POST" && url.pathname.endsWith("/approve")) {
      approvalCount += 1;
      currentRequest = {
        ...currentRequest,
        status: "approved",
        appointmentId: 99,
        confirmedAppointment: {
          id: 99,
          startTime: "2030-06-03T09:00:00.000Z",
          durationMinutes: 45,
          status: "booked",
          segments: [
            { position: 0, executionStage: 0, serviceName: "Manicure", professionalName: "Mariana Silva", startTime: "2030-06-03T09:00:00.000Z", durationMinutes: 45, priceCents: 2500 },
            { position: 1, executionStage: 0, serviceName: "Nail art", professionalName: "Beatriz Costa", startTime: "2030-06-03T09:00:00.000Z", durationMinutes: 30, priceCents: 900 },
          ],
        },
        history: [
          ...currentRequest.history,
          { id: 2, event_type: "request_approved", actor_type: "admin", actor_name: "Admin QA", from_status: "pending", to_status: "approved", reason: null, created_at: "2030-06-01T08:01:00.000Z" },
        ],
      };
      return route.fulfill({ json: { request: currentRequest, appointment: { id: 99 } } });
    }
    if (url.pathname === "/api/admin/appointment-requests/44") return route.fulfill({ json: currentRequest });
    const requestedStatus = url.searchParams.get("status");
    return route.fulfill({ json: !requestedStatus || requestedStatus === currentRequest.status ? [currentRequest] : [] });
  });
  await page.goto("/admin");
  const navigation = page.getByRole("tablist", { name: "Áreas da administração" });
  await expect(navigation.getByRole("group", { name: "Operação diária" }).getByRole("tab", { name: "Agenda" })).toBeVisible();
  await expect(navigation.getByRole("group", { name: "Gestão" })).toBeVisible();
  await expect(navigation.getByRole("group", { name: "Configurações" }).getByRole("tab", { name: "Horário" })).toBeVisible();
  await navigation.getByRole("tab", { name: "Agenda" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(navigation.getByRole("tab", { name: "Marcações" })).toBeFocused();
  await page.getByRole("tab", { name: "Pedidos" }).click();
  await expect(page.getByTestId("appointment-requests-manager")).toBeVisible();

  // Cache empty/composite views before the transition. Approval must invalidate
  // every status list, not only the list that happened to be open.
  await page.getByRole("button", { name: "Aprovado" }).click();
  await expect(page.getByText("Não existem pedidos neste estado.")).toBeVisible();
  await page.getByRole("button", { name: "Todos" }).click();
  await expect(page.getByText("Cliente QA")).toBeVisible();
  await page.getByRole("button", { name: "Pendente" }).click();
  await expect(page.getByRole("button", { name: "Pendente" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Todos" })).toHaveAttribute("aria-pressed", "false");
  const filterGroup = page.getByRole("group", { name: "Filtrar pedidos por estado" });
  await expect(filterGroup.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(filterGroup.getByTestId("selected-request-filter-mark")).toHaveCount(1);
  await expect(filterGroup.getByRole("button", { name: "Pendente" }).getByTestId("selected-request-filter-mark")).toBeVisible();
  const requests = page.getByRole("table", { name: "Pedidos de marcação" });
  const customerRow = requests.getByRole("row").filter({ hasText: "Cliente QA" });
  await expect(customerRow).toContainText("Manicure");
  await expect(customerRow).toContainText(testReceipt.reference);
  await expect(customerRow).toContainText("Mariana Silva");
  await expect(customerRow).toContainText("34,00");
  await expect(customerRow).toContainText("10:00");
  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 844 });
    expect(await requests.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.mouse.move(0, 0);
  await page.screenshot({ path: testInfo.outputPath("beauty-admin-requests-desktop.png"), animations: "disabled" });
  await customerRow.getByRole("button", { name: "Ver e decidir" }).click();
  const requestDialog = page.getByRole("dialog", { name: "Pedido de marcação" });
  await expect(page.getByText("Pedido recebido — aguarda aprovação do estabelecimento.")).toBeVisible();
  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 780 });
    await expectDialogWithinViewport(requestDialog);
  }
  await page.setViewportSize({ width: 320, height: 780 });
  await expectDialogWithinViewport(requestDialog);
  const requestBody = requestDialog.locator("[data-dialog-scroll-area]");
  await expect.poll(() => requestBody.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await requestBody.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(requestDialog.getByRole("heading", { name: "Pedido de marcação" })).toBeInViewport({ ratio: 1 });
  await expect(requestDialog.getByRole("button", { name: "Fechar" })).toBeInViewport({ ratio: 1 });
  await expect(requestDialog.getByRole("group", { name: "Decisão do pedido" })).toBeInViewport({ ratio: 1 });
  await requestBody.evaluate((el) => { el.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("pedido-detalhe-320x780.png"), animations: "disabled" });
  await expect(requestDialog).toContainText("Manicure");
  await expect(requestDialog).toContainText("Mariana Silva");
  await expect(requestDialog).toContainText("Nail art");
  await expect(requestDialog).toContainText("Beatriz Costa");
  const history = requestDialog.getByRole("list", { name: "Histórico do pedido" });
  await expect(history).toBeHidden();
  await requestDialog.getByText("Histórico e auditoria", { exact: true }).click();
  await expect(history).toBeVisible();
  await expect(history).toContainText("Pedido recebido");
  await expect(page.getByRole("list", { name: "Histórico do pedido" })).toContainText("Enviado pelo cliente");
  await expect(requestDialog.getByText("Em simultâneo", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enviar proposta" }).click();
  const proposalDialog = page.getByRole("dialog", { name: "Enviar proposta" });
  await expect(proposalDialog).toContainText("Escolha uma data e um dos horários disponíveis");
  await expect(proposalDialog.getByLabel("Hora")).toHaveCount(0);
  await expect(proposalDialog.getByRole("button", { name: "Escolher 10:00" })).toBeVisible();

  await proposalDialog.getByLabel("Data").fill("2030-06-04");
  await expect(proposalDialog.getByText("Não existem horários disponíveis nesta data. Escolha outro dia.")).toBeVisible();
  await expect(proposalDialog.getByRole("button", { name: "Registar proposta" })).toBeDisabled();

  await proposalDialog.getByLabel("Data").fill("2030-06-05");
  await expect(proposalDialog.getByText("Não foi possível consultar a disponibilidade.")).toBeVisible();
  await expect(proposalDialog.getByRole("button", { name: "Tentar novamente" })).toBeVisible();

  await proposalDialog.getByLabel("Data").fill("2030-06-03");
  await expect(proposalDialog.getByRole("button", { name: "Escolher 10:00" })).toBeVisible();
  await expect(proposalDialog.getByRole("button", { name: "Escolher 11:30" })).toBeVisible();
  await expect(proposalDialog.getByRole("button", { name: "Escolher 10:15" })).toHaveCount(0);
  await proposalDialog.getByRole("button", { name: "Escolher 10:00" }).click();
  expect(await contrastRatio(proposalDialog.getByRole("button", { name: "Escolher 10:00" }))).toBeGreaterThanOrEqual(4.5);
  const proposalSummary = proposalDialog.getByTestId("proposal-summary");
  await expect(proposalSummary).toContainText("3 de junho de 2030 às 10:00");
  await expect(proposalSummary).toContainText("Duração da marcação: 45 min");
  await expect(proposalSummary).not.toContainText("1h15");
  await expect(proposalSummary).toContainText("34,00 €");
  await expect(proposalSummary).toContainText("Manicure");
  await expect(proposalSummary).toContainText("Mariana Silva · em simultâneo");
  await expect(proposalSummary).toContainText("Nail art");
  await expect(proposalSummary).toContainText("Beatriz Costa · em simultâneo");
  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 780 });
    await expectDialogWithinViewport(proposalDialog);
    await expect(proposalDialog.getByRole("button", { name: "Cancelar" })).toBeInViewport({ ratio: 1 });
    await expect(proposalDialog.getByRole("button", { name: "Registar proposta" })).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await expectDialogWithinViewport(proposalDialog);
  const proposalBody = proposalDialog.locator("[data-dialog-scroll-area]");
  expect(await proposalBody.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await proposalDialog.getByRole("button", { name: "Cancelar" }).focus();
  await proposalBody.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(proposalSummary.getByText(/A disponibilidade será novamente validada/)).toBeInViewport({ ratio: 1 });
  await expect(proposalDialog.getByRole("button", { name: "Cancelar" })).toBeInViewport({ ratio: 1 });
  await proposalDialog.getByLabel("Data").focus();
  await setKeyboardViewport(page, 330);
  await expectDialogWithinViewport(proposalDialog);
  await expect(proposalDialog.getByLabel("Data")).toBeInViewport({ ratio: 1 });
  await expect(proposalDialog.getByRole("button", { name: "Cancelar" })).toBeInViewport({ ratio: 1 });
  await expect(proposalDialog.getByRole("button", { name: "Registar proposta" })).toBeInViewport({ ratio: 1 });
  await setKeyboardViewport(page);
  await page.setViewportSize({ width: 390, height: 940 });
  await proposalBody.evaluate((el) => { el.scrollTop = 0; });
  await proposalDialog.getByLabel("Data").blur();
  expect(await proposalBody.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await proposalDialog.screenshot({ path: testInfo.outputPath("proposal-availability-mobile.png"), animations: "disabled" });
  await proposalDialog.getByRole("button", { name: "Registar proposta" }).click();
  await expect(page.getByText("Horário indisponível", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Notifications (F8)").getByText(
    "O horário proposto não está disponível para todos os profissionais. Escolha outro horário.",
  )).toBeVisible();
  expect(rejectedProposalCount).toBe(1);
  expect(proposedStartTime).toBe("2030-06-03T09:00:00.000Z");
  expect(proposalAvailabilityDates).toEqual(expect.arrayContaining(["2030-06-02", "2030-06-04", "2030-06-05", "2030-06-03"]));
  await proposalDialog.getByRole("button", { name: "Cancelar" }).click();
  await requestDialog.getByRole("button", { name: "Recusar" }).click();
  const refusal = page.getByRole("dialog", { name: "Recusar pedido" });
  await refusal.getByLabel("Motivo opcional").fill("Texto de teste local");
  await setKeyboardViewport(page, 310);
  await expectDialogWithinViewport(refusal);
  await expect(refusal.getByRole("button", { name: "Cancelar" })).toBeInViewport({ ratio: 1 });
  await setKeyboardViewport(page);
  await refusal.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Aprovar horário pedido" }).click();
  await expect.poll(() => approvalCount).toBe(1);
  await expect(page.getByTestId("confirmed-appointment-summary")).toContainText("Horário confirmado");
  await expect(page.getByTestId("confirmed-appointment-summary")).toContainText("Mariana Silva");
  await expect(page.getByTestId("confirmed-appointment-summary")).toContainText("Beatriz Costa");
  await expect(page.getByText("Pedido aprovado — marcação confirmada.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Histórico do pedido" })).toContainText("Marcação aprovada");
  await expect(page.getByRole("list", { name: "Histórico do pedido" })).toContainText("Aprovada por Admin QA");
  await expect(page.getByText("A marcação foi criada e a disponibilidade voltou a ser validada.", { exact: true })).toBeVisible();
  await requestDialog.getByRole("button", { name: "Fechar" }).click();
  await expect(requestDialog).toBeHidden();

  await page.getByRole("button", { name: "Aprovado" }).click();
  await expect(page.getByText("Cliente QA")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver detalhe" })).toBeVisible();
  await page.getByRole("button", { name: "Todos" }).click();
  await expect(page.getByText("Cliente QA")).toBeVisible();
  expect(approvalCount).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await requests.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Ver detalhe" }).click();
  await expect(requestDialog).toBeVisible();
  await expect(requestDialog).toContainText("Mariana Silva");
  await requestDialog.getByText("Histórico e auditoria", { exact: true }).click();
  await expect(history).toBeVisible();
  expect(await requestDialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("Admin notifications keep unread and pending counters separate and open a secure location-scoped deep-link", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({
    json: { enabled: true, appointmentRequests: true, multiServiceAppointments: true },
  }));
  const request = {
    id: 44, locationId: 1, status: "pending", revision: 1, customerName: "Cliente Notificação",
    customerPhone: "+351912345678", customerEmail: "notificacao@example.test",
    requestedStartTime: "2030-06-02T09:00:00.000Z", appointmentId: null, refusalReason: null,
    createdAt: "2030-06-01T08:00:00.000Z", activeProposal: null,
    segments: [{ position: 0, executionStage: 0, serviceId: 11, barberId: 21, barberName: "Mariana Silva", startTime: "2030-06-02T09:00:00.000Z", durationMinutes: 45, serviceNameSnapshot: "Manicure", servicePriceCentsSnapshot: 2500 }],
    history: [{ id: 1, event_type: "request_created", actor_type: "client", actor_name: null, from_status: null, to_status: "pending", reason: null, created_at: "2030-06-01T08:00:00.000Z" }],
  };
  let readAt: string | null = null;
  let readCalls = 0;
  await page.route("**/api/admin/request-notifications**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname.endsWith("/77/read")) {
      readCalls += 1;
      readAt = "2030-06-01T08:02:00.000Z";
      return route.fulfill({ json: { read: true } });
    }
    if (route.request().method() === "POST" && url.pathname.endsWith("/read-all")) {
      readAt = "2030-06-01T08:02:00.000Z";
      return route.fulfill({ json: { updated: 1 } });
    }
    return route.fulfill({ json: {
      unreadCount: readAt ? 0 : 1,
      pendingDecisionCount: 1,
      items: [{
        id: 77, locationId: 1, requestId: 44, type: "new_request",
        customerName: "Cliente Notificação", requestedStartTime: "2030-06-02T09:00:00.000Z",
        services: [{ name: "Manicure", professionalName: "Mariana Silva" }],
        availableAt: "2030-06-01T08:00:00.000Z", createdAt: "2030-06-01T08:00:00.000Z", readAt,
      }],
    } });
  });
  await page.route("**/api/admin/request-notification-settings", async (route) => {
    const response = {
      emailEnabled: false, reminderEnabled: false, reminderDelayMinutes: 30,
      respectOpeningHours: true, externalEmailRuntimeEnabled: false,
      recipients: [
        { userId: 1, displayName: "Admin QA", email: "admin@example.test", eligible: true, configured: true, isActive: true, newRequestEmail: true, pendingReminderEmail: true },
        { userId: 2, displayName: "Sem acesso", email: "sem-acesso@example.test", eligible: false, configured: false, isActive: false, newRequestEmail: true, pendingReminderEmail: true },
      ],
    };
    return route.fulfill({ json: response });
  });
  await page.route("**/api/admin/appointment-requests**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/44")) return route.fulfill({ json: request });
    return route.fulfill({ json: [request] });
  });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/admin?tab=appointment-requests&locationId=1&requestId=44");
  const requestDialog = page.getByRole("dialog", { name: "Pedido de marcação" });
  await expect(requestDialog).toBeVisible();
  await expect(requestDialog).toContainText("Cliente Notificação");
  await requestDialog.getByRole("button", { name: "Fechar" }).click();
  await expect(page.getByTestId("pending-request-count")).toHaveText("1");
  await page.getByTestId("admin-notification-bell").click();
  const notificationPanel = page.getByTestId("admin-notification-panel");
  await expect(notificationPanel).toContainText("Novo pedido de marcação");
  await expect(notificationPanel).toContainText("Cliente Notificação");
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath("admin-notifications-desktop.png"), fullPage: true });
  await page.getByTestId("admin-notification-77").click();
  await expect(requestDialog).toBeVisible();
  await expect.poll(() => readCalls).toBe(1);
  await requestDialog.getByRole("button", { name: "Fechar" }).click();
  await expect(page.getByTestId("admin-notification-bell")).toHaveAttribute("aria-label", "Notificações");
  await expect(page.getByTestId("pending-request-count")).toHaveText("1");

  await page.getByRole("button", { name: "Configurar alertas" }).click();
  const settingsDialog = page.getByRole("dialog", { name: "Alertas de novos pedidos" });
  await expect(settingsDialog).toContainText("O envio externo está desligado nesta instalação");
  await expect(settingsDialog.getByText("Sem acesso ativo a esta localização")).toBeVisible();
  await settingsDialog.getByRole("button", { name: "Cancelar" }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("admin-notification-bell").click();
  await expect(notificationPanel).toBeVisible();
  await notificationPanel.getByRole("button", { name: /Por ler/ }).click();
  await expect(page.getByTestId("admin-notification-77")).toHaveCount(0);
  await notificationPanel.getByRole("button", { name: "Todas" }).click();
  await expect(page.getByTestId("admin-notification-77")).toBeVisible();
  expect(await notificationPanel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath("admin-notifications-mobile.png"), fullPage: true });
});

test("Admin presents proposed and refused requests with state-aware PT-PT history", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          (window as typeof window & { __copiedProposalLink?: string }).__copiedProposalLink = value;
        },
      },
    });
  });
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({
    json: { enabled: true, appointmentRequests: true, multiServiceAppointments: true },
  }));
  const baseRequest = {
    locationId: 1, revision: 2, customerPhone: "+351912345678", customerEmail: null,
    requestedStartTime: "2030-06-02T09:00:00.000Z", appointmentId: null,
    createdAt: "2030-06-01T08:00:00.000Z",
    segments: [{
      position: 0, executionStage: 0, serviceId: 11, barberId: 21, barberName: "Mariana Silva",
      startTime: "2030-06-02T09:00:00.000Z", durationMinutes: 45,
      serviceNameSnapshot: "Manicure", servicePriceCentsSnapshot: 2500,
    }],
  };
  const proposed = {
    ...baseRequest, id: 45, status: "proposed", customerName: "Cliente Proposta",
    customerEmail: "cliente-proposta@example.test", refusalReason: null,
    activeProposal: {
      id: 9,
      proposedStartTime: "2030-06-02T11:00:00.000Z",
      expiresAt: "2030-06-04T08:01:00.000Z",
      status: "active",
      communication: {
        emailStatus: "failed" as "failed" | "retry" | "disabled", canResendEmail: true, emailDeliveryRevision: 1, emailAttempts: 5,
        emailErrorCode: "EMAIL_PROVIDER_ERROR", emailSentAt: null,
      },
    },
    history: [
      { id: 1, event_type: "request_created", actor_type: "client", actor_name: null, from_status: null, to_status: "pending", reason: null, created_at: "2030-06-01T08:00:00.000Z" },
      { id: 2, event_type: "proposal_created", actor_type: "admin", actor_name: "Admin QA", from_status: "pending", to_status: "proposed", reason: null, created_at: "2030-06-01T08:01:00.000Z" },
    ],
  };
  const refused = {
    ...baseRequest, id: 46, status: "refused", customerName: "Cliente Recusado",
    refusalReason: "Agenda indisponível", activeProposal: null,
    history: [
      { id: 3, event_type: "request_created", actor_type: "client", actor_name: null, from_status: null, to_status: "pending", reason: null, created_at: "2030-06-01T09:00:00.000Z" },
      { id: 4, event_type: "request_refused", actor_type: "professional", actor_name: "Carla Ferreira", from_status: "pending", to_status: "refused", reason: "Agenda indisponível", created_at: "2030-06-01T09:01:00.000Z" },
    ],
  };
  let resendRequests = 0;
  await page.route("**/api/admin/appointment-requests**", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname.endsWith("/45/proposal-link")) {
      return route.fulfill({ json: { url: "https://beauty.example.test/appointment-request/proposal#token=safe-token" } });
    }
    if (route.request().method() === "POST" && url.pathname.endsWith("/45/proposal-email/resend")) {
      resendRequests++;
      return route.fulfill({ json: { queued: true, emailDeliveryRevision: 2 } });
    }
    if (url.pathname.endsWith("/45")) return route.fulfill({ json: proposed });
    if (url.pathname.endsWith("/46")) return route.fulfill({ json: refused });
    const requestedStatus = url.searchParams.get("status");
    const items = [proposed, refused].filter((item) => !requestedStatus || item.status === requestedStatus);
    return route.fulfill({ json: items });
  });

  await page.goto("/admin");
  await page.getByRole("tab", { name: "Pedidos" }).click();
  await page.getByRole("button", { name: "Proposta registada" }).click();
  await page.getByRole("button", { name: "Ver e decidir" }).click();
  let dialog = page.getByRole("dialog", { name: "Pedido de marcação" });
  await expect(dialog).toContainText("Foi registada uma proposta de alteração.");
  await expect(dialog).toContainText("Horário originalmente pedido");
  await expect(dialog).toContainText("Novo horário proposto");
  await expect(dialog.getByTestId("proposal-email-status")).toContainText("Falha no envio");
  await dialog.getByRole("button", { name: "Copiar ligação segura" }).click();
  await expect(page.getByText("Ligação copiada", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as typeof window & { __copiedProposalLink?: string }).__copiedProposalLink))
    .toBe("https://beauty.example.test/appointment-request/proposal#token=safe-token");
  await dialog.getByRole("button", { name: "Reenviar email" }).click();
  await expect(page.getByText("Reenvio agendado", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("proposal-communication-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("proposal-communication-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(dialog).toContainText("Novo horário proposto");
  await expect(dialog).toContainText("Proposto por Admin QA");
  await dialog.getByRole("button", { name: "Fechar" }).click();

  for (const [emailStatus, label] of [["retry", "Nova tentativa agendada"], ["disabled", "Email desativado"]] as const) {
    proposed.activeProposal.communication.emailStatus = emailStatus;
    proposed.activeProposal.communication.canResendEmail = false;
    await page.reload();
    await page.getByRole("tab", { name: "Pedidos" }).click();
    await page.getByRole("button", { name: "Proposta registada" }).click();
    await page.getByRole("button", { name: "Ver e decidir" }).click();
    await expect(dialog.getByTestId("proposal-email-status")).toContainText(label);
    await expect(dialog.getByRole("button", { name: "Reenviar email" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Copiar ligação segura" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Fechar" }).click();
  }
  expect(resendRequests).toBe(1);

  await page.getByRole("button", { name: "Recusado" }).click();
  await page.getByRole("button", { name: "Ver detalhe" }).click();
  dialog = page.getByRole("dialog", { name: "Pedido de marcação" });
  await expect(dialog).toContainText("Pedido recusado pelo estabelecimento.");
  await expect(dialog).toContainText("Pedido recusado");
  await expect(dialog).toContainText("Recusado por Carla Ferreira");
  await expect(dialog).toContainText("1 de junho de 2030, às 10:01");
  await expect(dialog).not.toContainText("request_refused");
});

test("Admin appointment list keeps one row and filters multi-service appointments by every professional", async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);

  const listProfessionals = [
    { id: 21, name: "Mariana Silva", specialty: "Unhas", color: "#d6a1ad", isVisible: true },
    { id: 22, name: "Carla Ferreira", specialty: "Estética", color: "#b98ba4", isVisible: true },
    { id: 23, name: "Beatriz Costa", specialty: "Pestanas", color: "#c9a17e", isVisible: true },
  ];
  const listServices = [
    { id: 11, name: "Manicure gel", price: 3500, duration: 60, isVisible: true },
    { id: 12, name: "Limpeza de pele", price: 4500, duration: 60, isVisible: true },
    { id: 13, name: "Extensão de pestanas", price: 3300, duration: 90, isVisible: true },
  ];
  const segment = (
    id: number,
    position: number,
    executionStage: number,
    serviceId: number,
    barberId: number,
    startTime: string,
    durationMinutes: number,
    serviceNameSnapshot: string,
    servicePriceCentsSnapshot: number,
  ) => ({
    id, appointmentId: 103, position, executionStage, serviceId, barberId, startTime,
    durationMinutes, bufferBeforeMinutesSnapshot: 0, bufferAfterMinutesSnapshot: 0,
    serviceNameSnapshot, servicePriceCentsSnapshot,
  });
  const common = {
    locationId: 1, customerPhone: "+351912345678", customerEmail: null,
    bufferBeforeMinutesSnapshot: 0, bufferAfterMinutesSnapshot: 0,
    manualOutsideHours: false, paymentMethod: "pending", canManage: true,
    rescheduleRevision: 0, notificationRevision: 0,
  };
  const appointments = [
    {
      ...common, id: 100, barberId: 21, serviceId: 11, startTime: "2030-06-01T08:00:00.000Z",
      durationMinutes: 60, serviceNameSnapshot: "Manicure gel", servicePriceCentsSnapshot: 3500,
      status: "completed", customerName: "Cliente Legacy", serviceSegments: [],
    },
    {
      ...common, id: 101, barberId: 21, serviceId: 11, startTime: "2030-06-01T10:00:00.000Z",
      durationMinutes: 120, serviceNameSnapshot: "Manicure gel + Nail art", servicePriceCentsSnapshot: 5000,
      status: "booked", customerName: "Cliente Mesmo Profissional",
      serviceSegments: [
        { ...segment(1011, 0, 0, 11, 21, "2030-06-01T10:00:00.000Z", 60, "Manicure gel", 3500), appointmentId: 101 },
        { ...segment(1012, 1, 1, 11, 21, "2030-06-01T11:00:00.000Z", 60, "Nail art", 1500), appointmentId: 101 },
      ],
    },
    {
      ...common, id: 103, barberId: 21, serviceId: 11, startTime: "2030-06-01T13:30:00.000Z",
      durationMinutes: 210, serviceNameSnapshot: "Manicure gel + Limpeza de pele + Extensão de pestanas",
      servicePriceCentsSnapshot: 11300, status: "booked", customerName: "Cliente Multi Profissional",
      communicationFailures: [{
        whatsappStatus: "failed",
        eventId: 8801,
        eventType: "appointment_confirmation",
        failedAt: "2030-06-01T13:20:00.000Z",
        emailStatus: "failed",
        emailSentAt: null,
        contactedAt: null,
        contactedByUserId: null,
        contactedByName: null,
        contactMethod: null,
      }],
      serviceSegments: [
        segment(1031, 0, 0, 11, 21, "2030-06-01T13:30:00.000Z", 60, "Manicure gel", 3500),
        segment(1032, 1, 1, 12, 22, "2030-06-01T14:30:00.000Z", 60, "Limpeza de pele", 4500),
        segment(1033, 2, 2, 13, 23, "2030-06-01T15:30:00.000Z", 90, "Extensão de pestanas", 3300),
      ],
    },
    {
      ...common, id: 104, barberId: 21, serviceId: 11, startTime: "2030-06-01T17:00:00.000Z",
      durationMinutes: 60, serviceNameSnapshot: "Manicure gel + Limpeza de pele", servicePriceCentsSnapshot: 8000,
      status: "booked", customerName: "Cliente Serviços Simultâneos",
      communicationFailures: [{
        whatsappStatus: "unconfirmed", eventId: 8802, eventType: "appointment_confirmation",
        failedAt: "2030-06-01T13:20:00.000Z", emailStatus: "not_needed", emailSentAt: null,
        contactedAt: null, contactedByUserId: null, contactedByName: null, contactMethod: null,
      }, {
        whatsappStatus: "failed", smsStatus: "delivered", eventId: 8803, eventType: "appointment_rescheduled",
        failedAt: "2030-06-01T13:24:00.000Z", emailStatus: "not_needed", emailSentAt: null,
        contactedAt: null, contactedByUserId: null, contactedByName: null, contactMethod: null,
      }, {
        whatsappStatus: "failed", smsStatus: "accepted", eventId: 8804, eventType: "appointment_updated",
        failedAt: "2030-06-01T13:28:00.000Z", emailStatus: "pending", emailSentAt: null,
        contactedAt: null, contactedByUserId: null, contactedByName: null, contactMethod: null,
      }],
      serviceSegments: [
        { ...segment(1041, 0, 0, 11, 21, "2030-06-01T17:00:00.000Z", 60, "Manicure gel", 3500), appointmentId: 104 },
        { ...segment(1042, 1, 0, 12, 23, "2030-06-01T17:00:00.000Z", 60, "Limpeza de pele", 4500), appointmentId: 104 },
      ],
    },
  ];
  const requestedProfessionalIds: Array<string | null> = [];
  const adminRescheduleAvailabilityRequests: unknown[] = [];
  const adminRescheduleMutations: unknown[] = [];
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({
    json: {
      enabled: true,
      appointmentRequests: true,
      multiServiceAppointments: true,
      parallelServiceScheduling: true,
      notificationDeliveryStatus: true,
    },
  }));
  await page.route("**/api/barbers?*", (route) => route.fulfill({ json: listProfessionals }));
  await page.route("**/api/services?*", (route) => route.fulfill({ json: listServices }));
  await page.route("**/api/appointments*", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.continue();
    const professionalId = url.searchParams.get("barberId");
    if (url.searchParams.get("scope") !== "team") requestedProfessionalIds.push(professionalId);
    const filtered = professionalId
      ? appointments.filter((appointment) => appointment.barberId === Number(professionalId)
        || appointment.serviceSegments.some((item) => item.barberId === Number(professionalId)))
      : appointments;
    return route.fulfill({ json: filtered });
  });
  await page.route("**/api/appointments/103/reschedule-availability", (route) => {
    const body = route.request().postDataJSON();
    adminRescheduleAvailabilityRequests.push(body);
    return route.fulfill({ json: {
      date: body.date,
      timeZone: "Europe/Lisbon",
      starts: ["2030-06-01T13:30:00.000Z", "2030-06-01T15:30:00.000Z"],
      durationMinutes: 210,
      totalPriceCents: 11300,
      segments: [
        { position: 0, executionStage: 0, serviceId: 11, barberId: 21, startOffsetMinutes: 0, durationMinutes: 60, serviceName: "Manicure gel", priceCents: 3500 },
        { position: 1, executionStage: 1, serviceId: 12, barberId: 22, startOffsetMinutes: 60, durationMinutes: 60, serviceName: "Limpeza de pele", priceCents: 4500 },
        { position: 2, executionStage: 2, serviceId: 13, barberId: 23, startOffsetMinutes: 120, durationMinutes: 90, serviceName: "Extensão de pestanas", priceCents: 3300 },
      ],
    } });
  });
  await page.route("**/api/appointments/103", (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    adminRescheduleMutations.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...appointments[2], startTime: "2030-06-01T15:30:00.000Z", rescheduleRevision: 1 } });
  });
  const manualContactRequests: unknown[] = [];
  await page.route("**/api/admin/appointments/103/communication-failures/8801/contacted", (route) => {
    manualContactRequests.push(route.request().postDataJSON());
    const failure = appointments[2].communicationFailures[0];
    failure.contactedAt = "2030-06-01T13:25:00.000Z";
    failure.contactedByUserId = 1;
    failure.contactedByName = "Admin QA";
    failure.contactMethod = "sms";
    return route.fulfill({ json: {
      created: true,
      eventId: 8801,
      contactedAt: failure.contactedAt,
      contactedByUserId: 1,
      contactedByName: "Admin QA",
      contactMethod: "sms",
    } });
  });

  await page.goto("/admin");
  await page.getByRole("tab", { name: "Agenda" }).click();
  await expect(page.locator('[data-testid="appointment-whatsapp-failure-badge"]:visible').first()).toBeVisible();
  await page.getByRole("tab", { name: "Marcações" }).click();
  await expect(page.getByText("4 registos")).toBeVisible();
  await expect(page.getByRole("button", { name: /Cliente Legacy/ })).toHaveCount(1);
  const legacyAssignments = page.getByTestId("appointment-100-service-assignment");
  await expect(legacyAssignments).toHaveCount(1);
  await expect(legacyAssignments).toContainText("Manicure gel");
  await expect(legacyAssignments).toContainText("Mariana Silva");
  const sameProfessionalRow = page.getByRole("button", { name: /Cliente Mesmo Profissional/ });
  await expect(sameProfessionalRow).toHaveCount(1);
  await expect(page.getByTestId("appointment-101-service-assignment")).toHaveCount(2);
  let multiRow = page.getByRole("button", { name: /Cliente Multi Profissional/ });
  await expect(multiRow).toHaveCount(1);
  const listFailureBadge = page.getByTestId("appointment-103-whatsapp-failure");
  await expect(listFailureBadge).toContainText("WhatsApp não entregue");
  await expect(page.getByTestId("appointment-104-whatsapp-failure")).toContainText("WhatsApp sem confirmação");
  await page.getByRole("button", { name: /Cliente Serviços Simultâneos/ }).click();
  const smsDetails = page.getByRole("dialog", { name: "Detalhes da marcação" });
  const bookingActions = smsDetails.getByRole("group", { name: "Ações da marcação" });
  await expect(bookingActions.getByTestId("appointment-action-edit")).toBeInViewport();
  await expect(bookingActions.getByTestId("appointment-action-cancel")).toBeHidden();
  await bookingActions.getByText("Mais ações", { exact: true }).click();
  await expect(bookingActions.getByRole("group", { name: "Alterações de estado e bloqueio" }).getByTestId("appointment-action-cancel")).toBeVisible();
  await expect(bookingActions.getByTestId("appointment-action-no-show")).toBeVisible();
  await expect(bookingActions.getByTestId("appointment-action-block-customer")).toBeVisible();
  await bookingActions.getByText("Mais ações", { exact: true }).click();
  await expect(smsDetails.getByRole("textbox", { name: "Notas internas" })).toBeHidden();
  await expect(smsDetails.getByTestId("appointment-service-schedule")).toContainText("Duração da marcação: 1h");
  await expect(smsDetails.getByTestId("appointment-service-schedule")).not.toContainText("Duração da marcação: 2h");
  const deliveredSms = smsDetails.getByTestId("appointment-communication-failure-8803");
  await expect(deliveredSms).toContainText("SMS entregue");
  await expect(deliveredSms).toContainText("Entrega confirmada por SMS");
  await expect(deliveredSms.getByTestId("appointment-mark-contacted-sms")).toHaveCount(0);
  const acceptedSms = smsDetails.getByTestId("appointment-communication-failure-8804");
  await expect(acceptedSms).toContainText("SMS aceite pelo fornecedor");
  await expect(acceptedSms).toContainText("Em acompanhamento");
  await expect(acceptedSms).not.toContainText("Entrega confirmada");
  const acceptedFixture = appointments[3].communicationFailures!.find(({ eventId }) => eventId === 8804)!;
  acceptedFixture.smsStatus = "delivered";
  await page.clock.fastForward(11_000);
  await expect(acceptedSms).toContainText("Entrega confirmada por SMS");
  await expect(acceptedSms.getByTestId("appointment-mark-contacted-sms")).toHaveCount(0);
  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 780 });
    await expectDialogWithinViewport(smsDetails);
  }
  await page.setViewportSize({ width: 320, height: 780 });
  await smsDetails.getByText("Notas internas", { exact: true }).click();
  const notes = smsDetails.getByRole("textbox", { name: "Notas internas" });
  await notes.focus();
  await setKeyboardViewport(page, 330);
  await expectDialogWithinViewport(smsDetails);
  await expect.poll(async () => notes.evaluate((element) => {
    const field = element.getBoundingClientRect();
    const modal = element.closest('[role="dialog"]')!.getBoundingClientRect();
    return field.top >= modal.top && field.bottom <= modal.bottom;
  })).toBe(true);
  await setKeyboardViewport(page);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await contrastRatio(listFailureBadge)).toBeGreaterThanOrEqual(4.5);
  await expect(multiRow).toContainText("14:30–18:00");
  await expect(multiRow).toContainText("3h30");
  const multiAssignments = page.getByTestId("appointment-103-service-assignment");
  await expect(multiAssignments).toHaveCount(3);
  await expect(multiAssignments.nth(0)).toHaveAttribute("title", "Manicure gel — Mariana Silva");
  await expect(multiAssignments.nth(1)).toHaveAttribute("title", "Limpeza de pele — Carla Ferreira");
  await expect(multiAssignments.nth(2)).toHaveAttribute("title", "Extensão de pestanas — Beatriz Costa");
  await page.getByTestId("appointments-list").screenshot({ path: testInfo.outputPath("appointments-multi-professional-desktop.png") });

  const professionalFilter = page.getByRole("combobox", { name: "Filtrar profissional" });
  for (const professional of listProfessionals) {
    await professionalFilter.click();
    await page.getByRole("option", { name: professional.name }).click();
    multiRow = page.getByRole("button", { name: /Cliente Multi Profissional/ });
    await expect(multiRow).toHaveCount(1);
    const filteredAssignments = page.getByTestId("appointment-103-service-assignment");
    const highlightedAssignment = filteredAssignments.filter({ hasText: professional.name });
    await expect(highlightedAssignment).toHaveAttribute("data-filter-match", "true");
    const highlightedText = highlightedAssignment.locator("span:not([aria-hidden='true'])");
    expect(await contrastRatio(highlightedText.first())).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(highlightedText.last())).toBeGreaterThanOrEqual(4.5);
    await expect(filteredAssignments.filter({ hasNotText: professional.name })).toHaveCount(2);
  }
  await page.getByTestId("appointments-list").screenshot({ path: testInfo.outputPath("appointments-filtered-professional-desktop.png") });
  expect(requestedProfessionalIds).toEqual(expect.arrayContaining(["21", "22", "23"]));

  await multiRow.click();
  let details = page.getByRole("dialog", { name: "Detalhes da marcação" });
  await expect(details.getByTestId("appointment-service-schedule")).toContainText("Duração da marcação: 3h30");
  const manicure = details.getByRole("listitem").filter({ hasText: "Manicure gel" });
  await expect(manicure).toContainText("Mariana Silva · 1h");
  await expect(manicure).toContainText("14:30–15:30");
  await expect(details).toContainText("35,00 €");
  const skinCare = details.getByRole("listitem").filter({ hasText: "Limpeza de pele" });
  await expect(skinCare).toContainText("Carla Ferreira · 1h");
  await expect(skinCare).toContainText("15:30–16:30");
  await expect(details).toContainText("45,00 €");
  const lashes = details.getByRole("listitem").filter({ hasText: "Extensão de pestanas" });
  await expect(lashes).toContainText("Beatriz Costa · 1h30");
  await expect(lashes).toContainText("16:30–18:00");
  await expect(details).toContainText("33,00 €");
  const communicationFailure = details.getByTestId("appointment-communication-failure-8801");
  await expect(communicationFailure).toContainText("WhatsApp não entregue — contactar cliente");
  expect(await contrastRatio(communicationFailure.getByText("WhatsApp não entregue — contactar cliente"))).toBeGreaterThanOrEqual(4.5);
  await expect(communicationFailure).toContainText("Confirmação da marcação");
  await expect(communicationFailure).toContainText("O email alternativo também falhou");
  await expect(communicationFailure.getByTestId("appointment-open-sms")).toHaveAttribute("href", "sms:+351912345678");
  await details.screenshot({ path: testInfo.outputPath("appointment-whatsapp-failure-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await details.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await details.screenshot({ path: testInfo.outputPath("appointment-whatsapp-failure-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await communicationFailure.getByTestId("appointment-mark-contacted-sms").click();
  await expect(communicationFailure).toContainText("Cliente contactada manualmente");
  await expect(communicationFailure.getByTestId("appointment-manual-contact-summary")).toContainText("Admin QA");
  await page.setViewportSize({ width: 390, height: 844 });
  await details.screenshot({ path: testInfo.outputPath("appointment-whatsapp-followup-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(manualContactRequests).toEqual([{ contactMethod: "sms" }]);
  await details.getByTestId("appointment-action-edit").click();
  const editor = page.getByRole("dialog", { name: "Editar marcação" });
  await page.setViewportSize({ width: 375, height: 812 });
  await expectDialogWithinViewport(editor);
  await expect(editor.getByTestId("multi-service-reschedule-editor")).toContainText("Reagendar a marcação completa");
  await expect(editor.getByTestId("multi-service-reschedule-editor")).toContainText("Manicure gel · Mariana Silva · 1h");
  await expect(editor.getByText("Permitir horários fora do horário normal")).toHaveCount(0);
  await editor.getByRole("combobox", { name: "Hora" }).click();
  await page.getByRole("option", { name: "16:30" }).click();
  await editor.getByTestId("edit-appointment-save").click();
  await expect(editor).toBeHidden();
  expect(adminRescheduleAvailabilityRequests).toContainEqual({ date: "2030-06-01", expectedRevision: 0 });
  expect(adminRescheduleMutations).toEqual([{
    startTime: "2030-06-01T15:30:00.000Z",
    expectedRevision: 0,
  }]);
  await details.getByRole("button", { name: "Fechar" }).click();
  await expect(page.getByTestId("appointment-103-whatsapp-failure")).toHaveCount(0);

  await professionalFilter.click();
  await page.getByRole("option", { name: "Todos os profissionais" }).click();
  await page.getByRole("button", { name: "Próximas" }).click();
  await expect(page.getByText("4 registos")).toBeVisible();
  await expect(page.getByRole("button", { name: /Cliente Multi Profissional/ })).toHaveCount(1);

  const statusFilter = page.getByRole("combobox", { name: "Filtrar por estado" });
  await statusFilter.click();
  await page.getByRole("option", { name: "Concluídas" }).click();
  await expect(page.getByText("1 de 4 registos")).toBeVisible();
  await expect(page.getByRole("button", { name: /Cliente Legacy/ })).toHaveCount(1);

  await statusFilter.click();
  await page.getByRole("option", { name: "Todos os estados" }).click();
  await page.getByRole("button", { name: /Cliente Serviços Simultâneos/ }).click();
  details = page.getByRole("dialog", { name: "Detalhes da marcação" });
  await expect(details).toContainText("Em simultâneo");
  await expect(details).toContainText("18:00–19:00");
  const unconfirmed = details.getByTestId("appointment-communication-failure-8802");
  await expect(unconfirmed).toContainText("WhatsApp sem confirmação");
  await expect(unconfirmed).toContainText("Tentativa em");
  await expect(unconfirmed).not.toContainText("WhatsApp não entregue");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await details.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await details.screenshot({ path: testInfo.outputPath("appointment-simultaneous-mobile.png") });
  await details.getByRole("button", { name: "Fechar" }).click();
  await expect(page.getByTestId("appointments-list")).toBeVisible();
  expect(await page.getByTestId("appointments-list").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByTestId("appointments-list").screenshot({ path: testInfo.outputPath("appointments-multi-professional-mobile.png") });
});

test("Admin appointment calendar keeps every Beauty day state readable", async ({ page }) => {
  await page.clock.install({ time: new Date("2030-06-01T08:00:00+01:00") });
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);

  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/admin");
    await page.getByRole("tab", { name: /Marca/ }).click();
    await page.getByRole("button", { name: /01 de junho/i }).click();

    const calendar = page.locator(".appointments-filter-calendar");
    await expect(calendar).toBeVisible();

    const selectedToday = calendar.locator(
      ".appointments-filter-calendar-day-today.appointments-filter-calendar-day-selected",
    );
    await expect(selectedToday).toHaveCount(1);
    await expect(selectedToday).toHaveAttribute("aria-selected", "true");
    expect(await contrastRatio(selectedToday)).toBeGreaterThanOrEqual(4.5);

    const nextDay = calendar
      .locator(".appointments-filter-calendar-day:not(.appointments-filter-calendar-day-outside)")
      .filter({ hasText: /^2$/ });
    await nextDay.click();

    const selectedNotToday = calendar.locator(
      ".appointments-filter-calendar-day-selected:not(.appointments-filter-calendar-day-today)",
    );
    const todayNotSelected = calendar.locator(
      ".appointments-filter-calendar-day-today:not(.appointments-filter-calendar-day-selected)",
    );
    await expect(selectedNotToday).toHaveCount(1);
    await expect(todayNotSelected).toHaveCount(1);
    expect(await contrastRatio(selectedNotToday)).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(todayNotSelected)).toBeGreaterThanOrEqual(4.5);

    const normalDay = calendar.locator(
      ".appointments-filter-calendar-day:not(.appointments-filter-calendar-day-selected):not(.appointments-filter-calendar-day-today):not(.appointments-filter-calendar-day-outside):not(:disabled)",
    ).first();
    await expect(normalDay).toBeVisible();
    expect(await contrastRatio(normalDay)).toBeGreaterThanOrEqual(4.5);
    await normalDay.hover();
    expect(await contrastRatio(normalDay)).toBeGreaterThanOrEqual(4.5);
    await selectedNotToday.focus();
    await page.keyboard.press("ArrowRight");
    const keyboardFocusedDay = calendar.locator(".appointments-filter-calendar-day:focus-visible");
    await expect(keyboardFocusedDay).toHaveCount(1);
    const focusStyle = await keyboardFocusedDay.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: Number.parseFloat(style.outlineWidth) };
    });
    expect(focusStyle.outlineStyle).toBe("solid");
    expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(2);

    const outsideDay = calendar.locator(".appointments-filter-calendar-day-outside").first();
    await expect(outsideDay).toBeVisible();
    expect(await contrastRatio(outsideDay)).toBeGreaterThanOrEqual(4.5);

    const disabledState = calendar.locator(
      ".appointments-filter-calendar-day:not(.appointments-filter-calendar-day-selected):not(.appointments-filter-calendar-day-today):not(.appointments-filter-calendar-day-outside)",
    ).last();
    await disabledState.evaluate((element) => {
      element.classList.add("appointments-filter-calendar-day-disabled");
      (element as HTMLButtonElement).disabled = true;
    });
    await expect(disabledState).toBeDisabled();
    expect(await contrastRatio(disabledState)).toBeGreaterThanOrEqual(4.5);

    expect(await calendar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
});

test("all Beauty v2 modules coexist with clickable team cards and a responsive certified profile", async ({ page }, testInfo) => {
  await mockBeautyV2(page);
  await page.unroute("**/api/beauty-v2/features");
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true,
    appointmentRequests: true,
    multiServiceAppointments: true,
    parallelServiceScheduling: true,
    notificationDeliveryStatus: true,
    consultationRole: true,
    teamProfiles: true,
    googleReviews: true,
    appointmentRequestsAvailable: true,
  } }));
  const profile = {
    professionalId: 21,
    slug: "mariana",
    name: "Mariana Silva",
    specialty: "Unhas e pedicure",
    bio: "Uma apresentação cuidada e autorizada.",
    avatar: null,
    displayOrder: 0,
    services: [{ id: 11, name: "Manicure", duration: 45, price: 2500 }],
    qualifications: [{ id: 1, kind: "certification", title: "Nail Expert", issuer: "Academia Beauty", completedYear: 2029, description: "Formação avançada.", certificateUrl: "/api/public/team-profile-certificates/501?locationId=1" }],
    testimonials: [{ authorDisplayName: "Cliente autorizada", quote: "Um atendimento excelente.", sourceLabel: "Opinião autorizada" }],
  };
  await page.route("**/api/public/team-profiles", (route) => route.fulfill({ json: [profile] }));
  await page.route("**/api/public/team-profiles/mariana", (route) => route.fulfill({ json: profile }));
  await page.route("**/api/public/team-profile-certificates/501?locationId=1", (route) => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  }));

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 960 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const homeCard = page.locator("#team article").filter({ has: page.locator('a[href="/equipa/mariana"]') });
    const homeLink = homeCard.getByRole("link");
    await expect(homeLink).toHaveCount(1);
    await expect(homeCard.getByText("Conhecer perfil")).toHaveCount(0);
    if (viewport.width < 600) {
      const photo = homeCard.getByRole("img");
      await photo.scrollIntoViewIfNeeded();
      const area = await photo.boundingBox();
      expect(area).not.toBeNull();
      await page.mouse.click(area!.x + area!.width / 2, area!.y + area!.height / 2);
    } else {
      await homeLink.focus();
      await expect(homeLink).toBeFocused();
      await homeLink.press("Enter");
    }
    await expect(page).toHaveURL(/\/equipa\/mariana$/);
    await page.goto("/equipa");
    const directoryCard = page.getByRole("link", { name: "Mariana Silva" });
    await expect(directoryCard).toHaveAttribute("href", "/equipa/mariana");
    await expect(page.getByText("Ver perfil")).toHaveCount(0);
    await directoryCard.getByRole("img").click();
    await expect(page).toHaveURL(/\/equipa\/mariana$/);
    await expect(page.getByRole("heading", { name: "Mariana Silva" })).toBeVisible();
    await expect(page.getByText("Nail Expert")).toBeVisible();
    await expect(page.getByRole("img", { name: "Certificado: Nail Expert" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Ver certificado" })).toHaveAttribute("href", "/api/public/team-profile-certificates/501?locationId=1");
    await expect(page.getByText("Um atendimento excelente.")).toBeVisible();
    for (const text of [
      "Uma apresentação cuidada e autorizada.",
      "Manicure · 45 min",
      "Formação avançada.",
      "Um atendimento excelente.",
    ]) {
      expect(await contrastRatio(page.getByText(text).first())).toBeGreaterThanOrEqual(4.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`team-profile-${viewport.width}.png`), fullPage: true });
  }

  await page.goto("/team");
  await expect(page.getByRole("link", { name: "Mariana Silva" })).toBeVisible();
  await page.goto("/team/21");
  await expect(page.getByRole("heading", { name: "Mariana Silva" })).toBeVisible();
  await page.getByRole("link", { name: /Pedir marcação com Mariana/ }).click();
  await expect(page).toHaveURL(/\/booking\?barberId=21&location=[a-z0-9-]+$/);
  await page.getByRole("button", { name: /Manicure/ }).click();
  await expect(page.getByRole("combobox", { name: /Profissional para Manicure/ })).toContainText("Ana");
});

test("public team profile keeps mixed qualifications compact and accessible at every supported viewport", async ({ page }, testInfo) => {
  await mockBeautyV2(page);
  await page.unroute("**/api/beauty-v2/features");
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true,
    appointmentRequests: true,
    multiServiceAppointments: true,
    parallelServiceScheduling: true,
    notificationDeliveryStatus: true,
    consultationRole: true,
    teamProfiles: true,
    googleReviews: true,
    appointmentRequestsAvailable: true,
  } }));

  const qualifications = [
    {
      id: 1,
      kind: "certification",
      title: "Especialização avançada em técnicas de manicure e cuidado das unhas",
      issuer: "Academia Beauty QA",
      completedYear: 2029,
      description: "Formação prática com foco na preparação, aplicação e acabamento, mantendo uma apresentação cuidada mesmo com textos mais extensos.",
      certificateUrl: "/api/public/team-profile-certificates/601?locationId=1",
    },
    {
      id: 2,
      kind: "diploma",
      title: "Pedicure profissional",
      issuer: "Instituto QA",
      completedYear: 2028,
      description: "Diploma vertical de demonstração.",
      certificateUrl: "/api/public/team-profile-certificates/602?locationId=1",
    },
    {
      id: 3,
      kind: "course",
      title: "Nail art contemporânea",
      issuer: "Formação QA",
      completedYear: 2030,
      description: null,
      certificateUrl: "/api/public/team-profile-certificates/603?locationId=1",
    },
    {
      id: 4,
      kind: "training",
      title: "Atendimento e experiência da cliente",
      issuer: "Programa interno QA",
      completedYear: 2030,
      description: "Qualificação publicada sem imagem de certificado.",
      certificateUrl: null,
    },
  ];

  await page.route("**/api/public/team-profiles/qa-layout", (route) => route.fulfill({ json: {
    professionalId: 31,
    slug: "qa-layout",
    name: "Profissional Beauty QA com nome extenso",
    specialty: "Manicure, pedicure e nail art",
    bio: "Uma apresentação profissional longa o suficiente para validar a leitura, o equilíbrio vertical e a adaptação do perfil a diferentes larguras de ecrã.",
    avatar: null,
    displayOrder: 0,
    services: [
      { id: 11, name: "Manicure", duration: 45, price: 2500 },
      { id: 12, name: "Pedicure", duration: 60, price: 3200 },
    ],
    qualifications,
    testimonials: [{ authorDisplayName: "Cliente autorizada QA", quote: "Uma experiência muito cuidada e profissional.", sourceLabel: "Opinião autorizada" }],
  } }));

  const certificateSvgs: Record<string, string> = {
    "601": '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700" viewBox="0 0 1200 700"><rect width="1200" height="700" rx="28" fill="#f7edf1"/><rect x="36" y="36" width="1128" height="628" rx="20" fill="none" stroke="#8e4262" stroke-width="5"/><text x="600" y="315" text-anchor="middle" font-family="sans-serif" font-size="70" font-weight="700" fill="#57263b">CERTIFICADO QA</text><text x="600" y="400" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#7d5063">FORMATO HORIZONTAL</text></svg>',
    "602": '<svg xmlns="http://www.w3.org/2000/svg" width="700" height="1100" viewBox="0 0 700 1100"><rect width="700" height="1100" rx="28" fill="#f4eee7"/><rect x="34" y="34" width="632" height="1032" rx="20" fill="none" stroke="#8e4262" stroke-width="5"/><text x="350" y="490" text-anchor="middle" font-family="sans-serif" font-size="54" font-weight="700" fill="#57263b">DIPLOMA QA</text><text x="350" y="560" text-anchor="middle" font-family="sans-serif" font-size="25" fill="#7d5063">VERTICAL</text></svg>',
    "603": '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900"><rect width="900" height="900" rx="28" fill="#eee5eb"/><circle cx="450" cy="450" r="330" fill="none" stroke="#8e4262" stroke-width="6"/><text x="450" y="420" text-anchor="middle" font-family="sans-serif" font-size="62" font-weight="700" fill="#57263b">CURSO QA</text><text x="450" y="500" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#7d5063">QUADRADO</text></svg>',
  };
  await page.route(/\/api\/public\/team-profile-certificates\/(601|602|603)(?:\?|$)/, (route) => {
    const certificateId = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    return route.fulfill({ contentType: "image/svg+xml", body: certificateSvgs[certificateId] });
  });

  const viewports = [
    { width: 320, height: 800, expectedFirstRow: 1 },
    { width: 390, height: 844, expectedFirstRow: 1 },
    { width: 768, height: 1024, expectedFirstRow: 2 },
    { width: 1440, height: 960, expectedFirstRow: 3 },
  ];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/equipa/qa-layout");
    await expect(page.getByRole("heading", { name: "Profissional Beauty QA com nome extenso" })).toBeVisible();

    const cards = page.getByTestId("qualification-card");
    await expect(cards).toHaveCount(4);
    await expect(page.getByTestId("certificate-preview")).toHaveCount(3);
    const certificateLinks = page.getByRole("link", { name: "Ver certificado" });
    await expect(certificateLinks).toHaveCount(3);
    await expect(certificateLinks.first()).toHaveAttribute("target", "_blank");
    await expect(certificateLinks.first()).toHaveAttribute("rel", "noreferrer");
    await certificateLinks.first().focus();
    await expect(certificateLinks.first()).toBeFocused();

    const fallbackImage = page.getByRole("img", { name: /Identidade visual de/ });
    await expect(fallbackImage).toBeVisible();
    expect(await fallbackImage.evaluate((image) => getComputedStyle(image).objectFit)).toBe("contain");

    const boxes = await cards.evaluateAll((elements) => elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, width: box.width };
    }));
    const firstRowCount = boxes.filter((box) => Math.abs(box.top - boxes[0].top) < 2).length;
    expect(firstRowCount).toBe(viewport.expectedFirstRow);
    expect(Math.max(...boxes.map((box) => box.width))).toBeLessThanOrEqual(337);

    const imageFits = await page.getByTestId("certificate-preview").locator("img").evaluateAll((images) => (
      images.map((image) => getComputedStyle(image).objectFit)
    ));
    expect(imageFits).toEqual(["contain", "contain", "contain"]);

    const previewRatios = await page.getByTestId("certificate-preview").evaluateAll((elements) => elements.map((element) => {
      const box = element.getBoundingClientRect();
      return box.width / box.height;
    }));
    for (const ratio of previewRatios) expect(ratio).toBeGreaterThanOrEqual(1.3);
    for (const ratio of previewRatios) expect(ratio).toBeLessThanOrEqual(1.36);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`team-profile-layout-${viewport.width}.png`), fullPage: true });
  }

  await page.route("**/api/public/team-profiles/qa-layout-empty", (route) => route.fulfill({ json: {
    professionalId: 32,
    slug: "qa-layout-empty",
    name: "Profissional sem qualificações",
    specialty: "Estética",
    bio: null,
    avatar: null,
    displayOrder: 1,
    services: [],
    qualifications: [],
    testimonials: [],
  } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/equipa/qa-layout-empty");
  await expect(page.getByRole("heading", { name: "Profissional sem qualificações" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Formação e experiência" })).toHaveCount(0);
  await expect(page.getByTestId("qualification-card")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Pedir marcação com/ })).toHaveCount(0);
  await expect(page.getByText("Esta profissional ainda não tem serviços disponíveis para marcação online.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);

  await page.route("**/api/public/team-profiles", (route) => route.fulfill({ json: [{
    professionalId: 32,
    slug: "qa-layout-empty",
    name: "Profissional sem fotografia",
    specialty: "Estética",
    bio: null,
    avatar: null,
    displayOrder: 1,
    services: [],
    qualifications: [],
    testimonials: [],
  }] }));
  await page.goto("/equipa");
  const directoryFallback = page.getByRole("img", { name: /Identidade visual de/ });
  await expect(directoryFallback).toBeVisible();
  expect(await directoryFallback.evaluate((image) => getComputedStyle(image).objectFit)).toBe("contain");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

test("settings managers confirm location-scoped Beauty v2 feature changes on desktop and mobile", async ({ page, request }, testInfo) => {
  const anonymousResponse = await request.get("/api/admin/beauty-v2/features?locationId=1");
  expect([401, 403]).toContain(anonymousResponse.status());

  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);

  const effective = {
    appointmentRequests: true,
    multiServiceAppointments: true,
    parallelServiceScheduling: false,
    notificationDeliveryStatus: false,
    consultationRole: false,
    teamProfiles: true,
    googleReviews: false,
  };
  const settings = Object.entries(effective).map(([featureName, enabled]) => ({ featureName, locationId: 1, enabled }));
  const updates: Array<{ featureName: string; body: { enabled: boolean; locationId: number } }> = [];

  await page.route("**/api/account/locations", (route) => route.fulfill({ json: [location] }));
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true,
    ...effective,
    appointmentRequestsAvailable: true,
  } }));
  await page.route("**/api/admin/beauty-v2/features**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { masterEnabled: true, settings, effective } });
    }
    const featureName = url.pathname.split("/").pop()!;
    const body = route.request().postDataJSON() as { enabled: boolean; locationId: number };
    updates.push({ featureName, body });
    effective[featureName as keyof typeof effective] = body.enabled;
    const setting = settings.find((item) => item.featureName === featureName)!;
    setting.enabled = body.enabled;
    return route.fulfill({ json: { setting, effectiveEnabled: body.enabled, masterEnabled: true } });
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 960 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/admin");
    await openAdminArea(page, "Funcionalidades");
    const panel = page.getByTestId("beauty-v2-feature-settings");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("switch")).toHaveCount(7);
    await expect(panel.getByText("Beauty Studio QA", { exact: false }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`feature-settings-${viewport.width}.png`), fullPage: true });

    await page.getByRole("switch", { name: "Desativar Perfis públicos da equipa" }).click();
    const viewportConfirmation = page.getByRole("alertdialog");
    const warning = viewportConfirmation.getByTestId("feature-change-warning");
    const destructiveAction = viewportConfirmation.getByTestId("feature-change-confirm");
    await expect(warning).toBeVisible();
    expect(await contrastRatio(viewportConfirmation.getByTestId("feature-change-description"))).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(warning)).toBeGreaterThanOrEqual(4.5);
    expect(await contrastRatio(destructiveAction)).toBeGreaterThanOrEqual(4.5);
    await page.waitForTimeout(250);
    await page.screenshot({ path: testInfo.outputPath(`feature-disable-confirmation-${viewport.width}.png`), fullPage: true });
    await viewportConfirmation.getByRole("button", { name: "Cancelar" }).click();
  }

  const teamProfilesSwitch = page.getByRole("switch", { name: "Desativar Perfis públicos da equipa" });
  await teamProfilesSwitch.click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("exclusivamente a Beauty Studio QA");
  await expect(confirmation).toContainText("imediatamente ocultos");
  await confirmation.getByRole("button", { name: "Confirmar alteração" }).click();
  await expect.poll(() => updates).toEqual([{
    featureName: "teamProfiles",
    body: { enabled: false, locationId: 1 },
  }]);
  await expect(page.getByRole("switch", { name: "Ativar Perfis públicos da equipa" })).toBeVisible();
  expect(Object.entries(effective).filter(([, enabled]) => enabled).map(([name]) => name).sort()).toEqual([
    "appointmentRequests",
    "multiServiceAppointments",
  ]);

  await page.getByRole("switch", { name: "Ativar Perfis públicos da equipa" }).click();
  const activationConfirmation = page.getByRole("alertdialog");
  await expect(activationConfirmation.getByTestId("feature-change-warning")).toBeVisible();
  expect(await contrastRatio(activationConfirmation.getByTestId("feature-change-description"))).toBeGreaterThanOrEqual(4.5);
  expect(await contrastRatio(activationConfirmation.getByTestId("feature-change-warning"))).toBeGreaterThanOrEqual(4.5);
  expect(await contrastRatio(activationConfirmation.getByTestId("feature-change-confirm"))).toBeGreaterThanOrEqual(4.5);
  await activationConfirmation.getByRole("button", { name: "Cancelar" }).click();
});

test("authorized Admin manages a private certificate image without exposing the original", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);

  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true,
    appointmentRequests: true,
    multiServiceAppointments: true,
    parallelServiceScheduling: true,
    notificationDeliveryStatus: true,
    consultationRole: true,
    teamProfiles: true,
    googleReviews: true,
    appointmentRequestsAvailable: true,
  } }));

  const baseProfile = {
    professionalId: 1,
    name: "Profissional QA",
    specialty: "Estética",
    avatar: null,
    bio: "Apresentação autorizada.",
    slug: "profissional-qa",
    displayOrder: 0,
    isPublished: true,
    publicationAuthorized: true,
    services: [],
    qualifications: [{
      id: 77,
      kind: "certification",
      title: "Certificação Beauty QA",
      issuer: "Academia QA",
      completedYear: 2030,
      description: null,
      displayOrder: 0,
      isPublished: true,
      publicationAuthorized: true,
      certificate: null,
    }],
    testimonials: [],
  };
  let certificate: Record<string, unknown> | null = null;
  const mutations: Array<{ method: string; body?: unknown }> = [];
  const previewPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );

  await page.route("**/api/admin/team-profiles/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (/\/certificates\/501\/preview$/.test(url.pathname)) {
      return route.fulfill({ contentType: "image/png", body: previewPng });
    }
    if (/\/qualifications\/77\/certificate$/.test(url.pathname) && method === "POST") {
      mutations.push({ method, body: { contentType: request.headers()["content-type"], byteLength: request.postDataBuffer()?.byteLength } });
      certificate = {
        id: 501,
        qualificationId: 77,
        state: "ready",
        isPublished: false,
        publicationAuthorized: false,
        mimeType: "image/webp",
        byteSize: 1024,
        createdAt: "2030-06-01T08:00:00.000Z",
        previewUrl: "/api/admin/team-profiles/1/certificates/501/preview?locationId=1",
      };
      return route.fulfill({ status: 201, json: certificate });
    }
    if (/\/certificates\/501$/.test(url.pathname) && method === "PATCH") {
      const body = request.postDataJSON();
      mutations.push({ method, body });
      certificate = { ...certificate, ...body };
      return route.fulfill({ json: certificate });
    }
    if (/\/certificates\/501$/.test(url.pathname) && method === "DELETE") {
      mutations.push({ method });
      certificate = null;
      return route.fulfill({ json: { removed: true, pendingCleanup: false } });
    }
    if (/\/api\/admin\/team-profiles\/\d+$/.test(url.pathname) && method === "GET") {
      return route.fulfill({ json: {
        ...baseProfile,
        professionalId: Number(url.pathname.split("/").pop()),
        qualifications: baseProfile.qualifications.map((item) => ({ ...item, certificate })),
      } });
    }
    return route.fallback();
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Equipa", exact: true }).click();
  await page.getByRole("button", { name: "Perfil público" }).first().click();
  const dialog = page.getByRole("dialog", { name: /Perfil público/ });
  await expect(dialog.getByText(/números de documento, assinaturas, moradas/)).toBeVisible();

  const fileInput = dialog.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
  await fileInput.setInputFiles({ name: "certificado.png", mimeType: "image/png", buffer: previewPng });
  await expect(dialog.getByRole("img", { name: "Pré-visualização de Certificação Beauty QA" })).toBeVisible();
  await expect(dialog.getByText(/WebP otimizado/)).toBeVisible();
  await dialog.screenshot({ path: testInfo.outputPath("team-certificate-admin-mobile.png") });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  await dialog.getByRole("checkbox", { name: "Autorização da imagem confirmada" }).click();
  await dialog.getByRole("checkbox", { name: "Publicar imagem" }).click();
  await expect.poll(() => mutations.filter((item) => item.method === "PATCH").length).toBe(2);
  expect(mutations.filter((item) => item.method === "PATCH").map((item) => item.body)).toEqual([
    { publicationAuthorized: true, isPublished: false },
    { publicationAuthorized: true, isPublished: true },
  ]);

  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(dialog.getByRole("img", { name: "Pré-visualização de Certificação Beauty QA" })).toBeVisible();
  await dialog.screenshot({ path: testInfo.outputPath("team-certificate-admin-desktop.png") });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  page.once("dialog", (confirmation) => confirmation.accept());
  await dialog.getByRole("button", { name: "Remover imagem" }).click();
  await expect(dialog.getByRole("img", { name: "Pré-visualização de Certificação Beauty QA" })).toHaveCount(0);
  expect(mutations.map((item) => item.method)).toEqual(["POST", "PATCH", "PATCH", "DELETE"]);
  expect(mutations[0]?.body).toEqual({ contentType: "image/png", byteLength: previewPng.byteLength });
});

test("team profile direct URL stays closed when the feature flag is disabled", async ({ page }) => {
  let profileRequestCount = 0;
  await page.route("**/api/locations", (route) => route.fulfill({ json: [location] }));
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, multiServiceAppointments: true,
    parallelServiceScheduling: false, notificationDeliveryStatus: false,
    consultationRole: false, teamProfiles: false, appointmentRequestsAvailable: true,
  } }));
  await page.route("**/api/public/team-profiles/**", (route) => {
    profileRequestCount += 1;
    return route.fulfill({ status: 500, body: "must not be requested" });
  });
  await page.goto("/equipa/mariana");
  await expect(page.getByRole("heading", { name: "Perfil não disponível" })).toBeVisible();
  expect(profileRequestCount).toBe(0);
});

test("Google review links are responsive, official and absent when the feature is disabled", async ({ page }, testInfo) => {
  await mockBeautyV2(page);
  await page.unroute("**/api/beauty-v2/features");
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, multiServiceAppointments: true,
    parallelServiceScheduling: false, notificationDeliveryStatus: false,
    consultationRole: false, teamProfiles: false, googleReviews: true,
    appointmentRequestsAvailable: true,
  } }));
  const reviewsUrl = "https://www.google.com/maps/place/Beauty+Studio+QA";
  const reviewRequestUrl = "https://g.page/r/CX_beauty-qa/review";
  let requestCount = 0;
  await page.route("**/api/public/google-reviews", (route) => {
    requestCount += 1;
    return route.fulfill({ json: {
      provider: "google", source: "links",
      links: { reviewsUrl, reviewRequestUrl }, summary: null, reviews: [],
    } });
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 960 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const section = page.locator("#google-reviews");
    await expect(section.getByRole("heading", { name: /opini/i })).toBeVisible();
    await expect(section.getByRole("link", { name: /Ver .* no Google/ })).toHaveAttribute("href", reviewsUrl);
    await expect(section.getByRole("link", { name: /Deixar uma/ })).toHaveAttribute("href", reviewRequestUrl);
    await expect(section.locator("[data-rating], [data-review-count], [data-google-review]" )).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`google-reviews-${viewport.width}.png`), fullPage: true });
  }
  expect(requestCount).toBe(2);

  await page.unroute("**/api/beauty-v2/features");
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, multiServiceAppointments: true,
    parallelServiceScheduling: false, notificationDeliveryStatus: false,
    consultationRole: false, teamProfiles: false, googleReviews: false,
    appointmentRequestsAvailable: true,
  } }));
  const requestsBeforeDisabledLoad = requestCount;
  await page.goto("/");
  await expect(page.locator("#google-reviews")).toHaveCount(0);
  expect(requestCount).toBe(requestsBeforeDisabledLoad);
});

test("authorized Admin configures and previews official Google review links", async ({ page }) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, multiServiceAppointments: true,
    parallelServiceScheduling: false, notificationDeliveryStatus: false,
    consultationRole: false, teamProfiles: false, googleReviews: true,
    appointmentRequestsAvailable: true,
  } }));
  const updates: unknown[] = [];
  await page.route("**/api/admin/google-reviews", async (route) => {
    if (route.request().method() === "PUT") {
      const input = route.request().postDataJSON() as Record<string, unknown>;
      updates.push(input);
      return route.fulfill({ json: {
        locationId: 1, configured: true, ...input, updatedAt: "2030-06-01T08:00:00.000Z",
      } });
    }
    return route.fulfill({ json: {
      locationId: 1, configured: false, googlePlaceId: null,
      googleMapsUrl: "", googleReviewRequestUrl: "", updatedAt: null,
    } });
  });

  await page.goto("/admin");
  await page.getByRole("tab", { name: /Estabelecimento|Localiza/ }).click();
  await page.getByRole("tab", { name: "Avaliações Google", exact: true }).click();
  await expect(page.getByText(/Configure apenas as liga/)).toBeVisible();
  await expect(page.getByText(/permanece oculta/)).toBeVisible();
  await page.getByLabel(/Liga.* ver as avalia/).fill("https://www.google.com/maps/place/Beauty+Studio+QA");
  await page.getByLabel(/Liga.* deixar uma avalia/).fill("https://g.page/r/CX_beauty-qa/review");
  await page.getByLabel(/Google Place ID/).fill("ChIJN1t_tDeuEmsRUsoyG83frY4");
  await expect(page.getByText(/visualiza/).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Ver .* no Google/ })).toBeVisible();
  await page.getByRole("button", { name: /Guardar liga/ }).click();
  await expect.poll(() => updates.length).toBe(1);
  expect(updates[0]).toEqual({
    googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
    googleMapsUrl: "https://www.google.com/maps/place/Beauty+Studio+QA",
    googleReviewRequestUrl: "https://g.page/r/CX_beauty-qa/review",
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText(/Configure apenas as liga/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

type CompatibilityFixturePair = {
  firstServiceId: number;
  secondServiceId: number;
  allowSameStart?: boolean;
  allowPartialOverlap?: boolean;
};

const compatibilityEndpoint = "**/api/admin/parallel-service-compatibilities";

async function openServiceConfiguration(page: Page) {
  await openAdminArea(page, "Serviços");
}

async function pickCompatibilityService(page: Page, name: string, search = name) {
  await page.getByRole("combobox", { name: "Serviço a configurar", exact: true }).click();
  await page.getByRole("combobox", { name: "Procurar serviço" }).fill(search);
  await page.getByRole("option", { name, exact: true }).click();
}

async function prepareServiceConfiguration(page: Page, catalogue = services) {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok()).toBe(true);
  await page.route(/\/api\/services(?:\?.*)?$/, (route) => route.fulfill({ json: catalogue }));
  await page.route(/\/api\/barbers(?:\?.*)?$/, (route) => route.fulfill({ json: professionals }));
  await page.route("**/api/beauty-v2/features", (route) => route.fulfill({ json: {
    enabled: true, appointmentRequests: true, appointmentRequestsAvailable: true,
    multiServiceAppointments: true, parallelServiceScheduling: true, googleReviews: true,
  } }));
  await page.route("**/api/admin/google-reviews", (route) => route.fulfill({ json: {
    googleReviewPublicUrl: null, googleReviewWriteUrl: null,
  } }));
}

test("Beauty services keep the catalogue first and save all compatibility modes symmetrically", async ({ page }, testInfo) => {
  await prepareServiceConfiguration(page);
  let settings = {
    partialOverlapEnabled: true,
    pairs: [
      { firstServiceId: 11, secondServiceId: 12 },
      { firstServiceId: 11, secondServiceId: 15, allowSameStart: true, allowPartialOverlap: false },
      { firstServiceId: 16, secondServiceId: 18, allowSameStart: false, allowPartialOverlap: true },
    ] as CompatibilityFixturePair[],
  };
  const writes: Array<{ pairs: CompatibilityFixturePair[]; partialOverlapEnabled?: boolean }> = [];
  let reads = 0;
  await page.route(compatibilityEndpoint, (route) => {
    if (route.request().method() === "GET") {
      reads += 1;
    } else {
      expect(route.request().method()).toBe("PUT");
      const payload = route.request().postDataJSON() as typeof writes[number];
      writes.push(payload);
      settings = { pairs: payload.pairs, partialOverlapEnabled: payload.partialOverlapEnabled ?? settings.partialOverlapEnabled };
    }
    return route.fulfill({ json: settings });
  });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/admin");
  await openServiceConfiguration(page);
  const tabs = page.getByRole("tablist", { name: "Gestão de serviços" });
  await expect(tabs.getByRole("tab", { name: "Serviços", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("admin-service-card-11")).toBeVisible();
  await expect(page.getByRole("button", { name: "Adicionar Serviço", exact: true })).toBeVisible();
  await expect(page.getByTestId("parallel-service-compatibilities")).toHaveCount(0);
  expect(reads).toBe(0);
  await page.screenshot({ path: testInfo.outputPath("servicos-desktop.png"), animations: "disabled" });

  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  await pickCompatibilityService(page, "Manicure");
  const pair = (name: string) => page.getByRole("combobox", { name: "Compatibilidade com " + name, exact: true });
  await expect(pair("Nail art")).toHaveValue("same");
  await pair("Pedicure spa").selectOption("staggered");
  await pair("Design de sobrancelhas").selectOption("both");
  await pair("Lifting de pestanas").selectOption("none");

  // Edits are visible from either service even before saving.
  await tabs.getByRole("tab", { name: "Regras de agendamento" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Alterações por guardar" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  await pickCompatibilityService(page, "Design de sobrancelhas");
  await expect(pair("Manicure")).toHaveValue("both");
  await page.getByRole("button", { name: "Guardar alterações" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].partialOverlapEnabled).toBeUndefined();
  expect(writes[0].pairs).toEqual(expect.arrayContaining([
    expect.objectContaining({ firstServiceId: 11, secondServiceId: 12 }),
    { firstServiceId: 11, secondServiceId: 13, allowSameStart: false, allowPartialOverlap: true },
    { firstServiceId: 11, secondServiceId: 14, allowSameStart: true, allowPartialOverlap: true },
    { firstServiceId: 16, secondServiceId: 18, allowSameStart: false, allowPartialOverlap: true },
  ]));
  expect(writes[0].pairs).toHaveLength(4);
  expect(writes[0].pairs.every(({ firstServiceId, secondServiceId }) => firstServiceId < secondServiceId)).toBe(true);

  await page.reload();
  await openServiceConfiguration(page);
  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  for (const [service, value] of [["Nail art", "same"], ["Pedicure spa", "staggered"], ["Design de sobrancelhas", "both"], ["Lifting de pestanas", "none"]]) {
    await pickCompatibilityService(page, service);
    await expect(pair("Manicure")).toHaveValue(value);
  }
  await pickCompatibilityService(page, "Manicure");
  await page.getByRole("checkbox", { name: "Só compatibilidades configuradas" }).check();
  await expect(page.getByTestId("parallel-service-compatibilities").getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("combobox", { name: "Procurar serviço" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("compatibilidades-desktop.png"), animations: "disabled" });

  await tabs.getByRole("tab", { name: "Regras de agendamento" }).click();
  const staggered = page.getByRole("checkbox", { name: "Permitir sobreposição com inícios diferentes" });
  await expect(staggered).toBeChecked();
  const oldPairs = settings.pairs;
  await staggered.uncheck();
  await page.getByRole("button", { name: "Guardar alterações" }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].partialOverlapEnabled).toBe(false);
  expect(writes[1].pairs).toEqual(oldPairs);
  await page.reload();
  await openServiceConfiguration(page);
  await tabs.getByRole("tab", { name: "Regras de agendamento" }).click();
  await expect(staggered).not.toBeChecked();
  await expect(tabs.getByRole("tab", { name: "Regras de agendamento" })).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: testInfo.outputPath("regras-desktop.png"), animations: "disabled" });
  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  await expect(page.getByText(/As autorizações ficam guardadas/)).toBeVisible();
  await pickCompatibilityService(page, "Pedicure spa");
  await expect(pair("Manicure")).toHaveValue("staggered");
});

test("Beauty Admin configuration fits mobile with a large catalogue and keeps other areas accessible", async ({ page }, testInfo) => {
  const hidden = { ...services[1], isVisible: false, isActive: false };
  const largeCatalogue = [services[0], hidden, ...services.slice(2), ...Array.from({ length: 88 }, (_, index) => ({
    ...services[0], id: 101 + index, name: "Tratamento " + String(index + 1).padStart(2, "0"),
  })), { ...services[0], id: 189, name: "Água Termal e Massagem de Relaxamento Profundo", categoryId: 4 }];
  await prepareServiceConfiguration(page, largeCatalogue);
  await page.route(/\/api\/admin\/(?:appointment-requests|expense-series)(?:\?.*)?$/, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/service-categories", (route) => route.fulfill({ json: [
    { id: 4, name: "Bem-estar", sortOrder: 0, isActive: true, serviceCount: 1 },
  ] }));
  const visibilityUpdates: boolean[] = [];
  await page.route("**/api/services/12", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    const { isVisible } = route.request().postDataJSON() as { isVisible: boolean };
    hidden.isVisible = isVisible;
    hidden.isActive = isVisible;
    visibilityUpdates.push(isVisible);
    await route.fulfill({ json: hidden });
  });
  const compatibilitySettings = {
    partialOverlapEnabled: true,
    pairs: [
      { firstServiceId: 11, secondServiceId: 13, allowSameStart: true, allowPartialOverlap: true },
      { firstServiceId: 11, secondServiceId: 189, allowSameStart: false, allowPartialOverlap: true },
      { firstServiceId: 11, secondServiceId: 12, allowSameStart: true, allowPartialOverlap: false },
    ],
  };
  await page.route(compatibilityEndpoint, (route) => route.fulfill({ json: compatibilitySettings }));
  const navigation = page.getByRole("tablist", { name: "Áreas da administração" });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const selectedTab = (name: string) => navigation.getByRole("tab", { name, exact: true });

  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto("/admin");
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 780 });
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(selectedTab("Agenda")).toHaveAttribute("aria-selected", "true");
    await expect(selectedTab("Marcações")).toBeVisible();
    await expect(selectedTab("Pedidos")).toBeVisible();
    await expect(selectedTab("Serviços")).toBeHidden();
    const agenda = await page.getByRole("tabpanel", { name: "Agenda", exact: true }).boundingBox();
    expect(agenda?.y, `Agenda starts early at ${width}px`).toBeLessThan(235);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await menu.click();
    await expect(selectedTab("Serviços")).toBeVisible();
    await expect(navigation.getByRole("group", { name: "Configurações" })).toBeVisible();
    await selectedTab("Serviços").focus();
    await page.keyboard.press("ArrowRight");
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(selectedTab("Serviços")).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(selectedTab("Serviços")).toBeHidden();
  }
  await page.setViewportSize({ width: 390, height: 780 });
  await page.screenshot({ path: testInfo.outputPath("navegacao-mobile.png"), animations: "disabled" });
  await menu.click();
  await page.screenshot({ path: testInfo.outputPath("menu-mobile.png"), animations: "disabled" });
  await page.setViewportSize({ width: 320, height: 780 });
  await openServiceConfiguration(page);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Serviços", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Gestão de serviços" });
  const catalogue = page.getByRole("region", { name: "Catálogo de serviços" });
  await expect(catalogue.getByRole("rowheader")).toHaveCount(15);
  await expect(catalogue.getByText("97 serviços", { exact: true })).toBeVisible();
  await expect(catalogue.getByText("25,00 €").first()).toBeVisible();
  await catalogue.getByRole("combobox", { name: "Estado" }).selectOption("available");
  await expect(catalogue.getByRole("rowheader")).toHaveCount(7);
  await expect(catalogue.getByText("Pode ser marcado").first()).toBeVisible();
  await catalogue.getByRole("combobox", { name: "Estado" }).selectOption("all");
  await catalogue.getByRole("button", { name: "Página seguinte do catálogo" }).click();
  await expect(catalogue.getByText("Página 2 de 7")).toBeVisible();
  await catalogue.getByRole("combobox", { name: "Categoria" }).selectOption("4");
  const lastService = page.getByTestId("admin-service-card-189");
  await expect(lastService).toBeVisible();
  await expect(catalogue.getByRole("rowheader")).toHaveCount(1);
  await catalogue.getByRole("searchbox", { name: "Pesquisar serviços" }).fill("agua termal");
  await expect(lastService).toBeVisible();
  await lastService.getByRole("button", { name: "Editar", exact: true }).click();
  const editDialog = page.getByRole("dialog");
  await expectDialogWithinViewport(editDialog);
  await editDialog.getByRole("button", { name: /Guardar/ }).scrollIntoViewIfNeeded();
  await expect(editDialog.getByRole("button", { name: /Guardar/ })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(editDialog).toHaveCount(0);
  await lastService.getByRole("button", { name: "Remover", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Voltar" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await catalogue.getByRole("combobox", { name: "Categoria" }).selectOption("all");
  await catalogue.getByRole("searchbox").fill("");
  await catalogue.getByRole("combobox", { name: "Estado" }).selectOption("hidden");
  const inactive = page.getByTestId("admin-service-card-12");
  await expect(catalogue.getByRole("rowheader")).toHaveCount(1);
  await expect(inactive.getByText("Oculto", { exact: true })).toBeVisible();
  await expect(inactive.getByText("Indisponível", { exact: true })).toBeVisible();

  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  const frozen = page.getByText("Autorizações com serviços desativados (1)", { exact: true });
  await frozen.click();
  await expect(page.getByText("Manicure · Nail art (desativado)", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Compatibilidade com Nail art" })).toHaveCount(0);

  await tabs.getByRole("tab", { name: "Serviços" }).click();
  await catalogue.getByRole("combobox", { name: "Estado" }).selectOption("hidden");
  await inactive.getByRole("button", { name: "Mostrar", exact: true }).click();
  await expect.poll(() => visibilityUpdates.length).toBe(1);
  await expect(inactive).toHaveCount(0);
  await catalogue.getByRole("combobox", { name: "Estado" }).selectOption("all");
  await expect(inactive.getByText("Visível", { exact: true })).toBeVisible();
  await expect(page.getByText("Serviço visível no site.", { exact: true })).toBeHidden({ timeout: 10_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath("catalogo-mobile-320.png"), animations: "disabled" });
  await tabs.getByRole("tab", { name: "Compatibilidades" }).click();
  await pickCompatibilityService(page, "Manicure");
  const panel = page.getByTestId("parallel-service-compatibilities");
  await expect(frozen).toHaveCount(0);
  await panel.getByRole("searchbox").fill("Nail art");
  await expect(panel.getByRole("combobox", { name: "Compatibilidade com Nail art" })).toHaveValue("same");
  await panel.getByRole("searchbox").fill("");
  await expect(panel.locator("ul").last().getByRole("listitem")).toHaveCount(12);
  await expect(panel.getByText("Página 1 de 8")).toBeVisible();
  await panel.getByRole("button", { name: "Página seguinte" }).click();
  await expect(panel.getByText("Página 2 de 8")).toBeVisible();
  await panel.getByRole("searchbox", { name: "Pesquisar outros serviços" }).fill("agua termal");
  await expect(panel.locator("ul").last().getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByRole("combobox", { name: "Compatibilidade com Água Termal e Massagem de Relaxamento Profundo" })).toHaveValue("staggered");
  await panel.getByRole("searchbox").fill("");
  await panel.getByRole("checkbox", { name: "Só compatibilidades configuradas" }).check();
  await expect(panel.locator("ul").last().getByRole("listitem")).toHaveCount(3);
  await panel.getByText("Ver exemplos de simultaneidade", { exact: true }).click();
  await expect(panel.getByText(/Cabelo 10h00–11h00 e manicure 10h30–11h00/)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  const tabWidths = await tabs.getByRole("tab").evaluateAll((buttons) => buttons.map((button) => [button.clientWidth, button.scrollWidth]));
  expect(tabWidths.every(([width, scrollWidth]) => scrollWidth <= width + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("compatibilidades-mobile-320.png"), fullPage: true, animations: "disabled" });

  await page.setViewportSize({ width: 390, height: 844 });
  await tabs.getByRole("tab", { name: "Regras de agendamento" }).click();
  await expect(page.getByRole("button", { name: "Abrir Horário" })).toBeVisible();
  await page.getByRole("button", { name: "Abrir Horário" }).click();
  await expect(page.locator('[aria-current="page"]')).toHaveText("Horário");

  await openAdminArea(page, "Equipa");
  const teamCard = page.getByTestId("team-barber-card").first();
  await expect(teamCard.getByRole("button", { name: "Editar", exact: true })).toBeVisible();
  expect((await teamCard.locator("img").boundingBox())!.height).toBeLessThanOrEqual(60);
  await expect(teamCard.getByRole("button", { name: /remover/i })).toBeHidden();
  await teamCard.getByText("Mais ações", { exact: true }).click();
  await teamCard.getByRole("button", { name: /remover/i }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Voltar" }).click();

  await openAdminArea(page, "Estabelecimento");
  const locationTabs = page.getByRole("tablist", { name: "Configuração do estabelecimento" });
  await expect(locationTabs.getByRole("tab", { name: "Dados do estabelecimento" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: /Editar/ }).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: /Ligação para ver as avaliações/ })).toHaveCount(0);
  await locationTabs.getByRole("tab", { name: "Avaliações Google" }).click();
  await expect(page.getByRole("textbox", { name: /Ligação para ver as avaliações/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);

  for (const name of ["Agenda", "Marcações", "Pedidos", "Complementos / Extras", "Consumos por Serviço", "Bloqueados", "Relatórios", "Funcionalidades"]) {
    await openAdminArea(page, name);
    expect(await page.getByRole("tabpanel", { name, exact: true }).count(), name).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(391);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(menu).toBeHidden();
  await expect(selectedTab("Serviços")).toBeVisible();
  await expect(navigation.getByRole("group", { name: "Configurações" })).toBeVisible();
  await openServiceConfiguration(page);
  await expect(catalogue.getByRole("columnheader", { name: "Marcação online" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("catalogo-desktop.png"), animations: "disabled" });
});

test("Beauty keeps the Agenda operational and moves the business summary into salon management", async ({ page }) => {
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Beauty-v2-Admin-2026!" },
  });
  expect(login.ok(), await login.text()).toBe(true);
  await page.setViewportSize({ width: 1366, height: 900 });
  let dashboardRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/admin/dashboard") dashboardRequests++;
  });
  await page.goto("/admin");
  await expect(page.getByTestId("weekly-agenda")).toBeVisible();
  expect(dashboardRequests).toBe(0);
  await expect(page.getByRole("heading", { name: "Dashboard de negócio" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Gestão do salão" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard de negócio" })).toBeVisible();
  await expect(page.getByTestId("dashboard-payment-breakdown")).toBeVisible();
  await expect(page.getByTestId("weekly-agenda")).not.toBeVisible();
  expect(dashboardRequests).toBeGreaterThan(0);

  await page.setViewportSize({ width: 320, height: 780 });
  await expect(page.getByText("Gestão do salão", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.getByRole("tab", { name: "Agenda", exact: true }).click();
  await expect(page.getByTestId("weekly-agenda").filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Dashboard de negócio" })).not.toBeVisible();
});

test("a lost Beauty request response is retried using the original payload despite edited contact details", async ({page}) => {
   await page.clock.install({time:new Date("2030-06-01T08:00:00+01:00")});
   await mockBeautyV2(page);
   const submitted:unknown[]=[];
   await page.route("**/api/appointment-requests",async route=>{
     submitted.push(route.request().postDataJSON());
     if(submitted.length===1)return route.abort("failed");
     await route.fulfill({status:200,json:{request:mockSubmittedRequest(route.request().postDataJSON()),reused:true}});
   });
   await page.goto("/booking");
   await page.getByRole("button",{name:/Manicure/}).click();
   await page.getByRole("combobox").first().click();
   await page.getByRole("option",{name:"Ana"}).click();
   await page.getByRole("button",{name:/10:00/}).click();
   await page.getByLabel("Nome *").fill("QA pedido original");
   await page.getByLabel("Telemóvel *").fill("912345678");
   await page.getByRole("button",{name: "Enviar pedido sem WhatsApp/SMS"}).click();
   await expect(page.getByText(/O resultado do pedido anterior está por confirmar/)).toBeVisible();
   await page.getByLabel("Nome *").fill("QA edição posterior");
   await page.getByRole("button",{name:"Consultar pedido anterior"}).click();
   await expect(page.getByRole("heading",{name:"Pedido enviado com sucesso!"})).toBeVisible();
   expect(submitted).toHaveLength(2);expect(submitted[1]).toEqual(submitted[0]);
 });
test("new professionals receive only available default services", async ({ request }) => {
  const login = await request.post("/api/admin/login", {data:{username:"admin", password:"Playwright-Beauty-v2-Admin-2026!"}});
  expect(login.ok()).toBe(true);
  const createService = async (name:string, isVisible:boolean) => {
    const response = await request.post("/api/services", {data:{name, description:"QA", price:1000, duration:30, isVisible}});
    expect(response.status()).toBe(201);
    return response.json();
  };
  const visible = await createService("QA Active", true);
  const hidden = await createService("QA Hidden", false);
  const response = await request.post("/api/barbers", {data:{name:"QA Default Services", specialty:"QA", color:"#334455", isVisible:false}});
  expect(response.status()).toBe(201);
  const assigned = (await response.json()).serviceIds;
  expect(assigned).toContain(visible.id);
  expect(assigned).not.toContain(hidden.id);
});
test("mixed flexible choice presents assigned professionals and submits their exact plan", async ({page})=>{
  await page.clock.install({time:new Date("2030-06-01T08:00:00+01:00")});
  await mockBeautyV2(page);
  const start="2030-06-01T09:00:00.000Z";
  const segments=[
    {position:0,executionStage:0,serviceId:11,barberId:21,startOffsetMinutes:0,durationMinutes:45,serviceName:"Manicure",priceCents:2500},
    {position:1,executionStage:1,serviceId:12,barberId:22,startOffsetMinutes:45,durationMinutes:30,serviceName:"Nail art",priceCents:900}
  ];
  let sent=0;
  await page.route("**/api/appointment-requests/availability",async route=>{
    const input=route.request().postDataJSON();
    expect(input.services).toEqual([{serviceId:11,barberId:0},{serviceId:12,barberId:22}]);
    await route.fulfill({json:{date:"2030-06-01",timeZone:"Europe/Lisbon",executionMode:"sequential",starts:[start],
      parallelEligible:false,sequentialDurationMinutes:75,parallelDurationMinutes:null,durationMinutes:75,totalPriceCents:3400,segments,
      flexiblePlans:[{startTime:start,segmentStarts:[start,"2030-06-01T09:45:00.000Z"],durationMinutes:75,totalPriceCents:3400,segments}]}});
  });
  await page.route("**/api/appointment-requests",async route=>{
    const input=route.request().postDataJSON();sent++;
    expect(input.services).toEqual([{serviceId:11,barberId:21},{serviceId:12,barberId:22}]);
    expect(input.startTime).toBe(start);
    await route.fulfill({status:201,json:{request:{...mockSubmittedRequest(input),holdExpiresAt:"2030-06-01T09:00:00.000Z"},receipt:testReceipt,reused:false}});
  });
  for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
    await page.setViewportSize(viewport);
    await page.goto("/booking");
    await page.getByRole("button",{name:/Manicure/}).click();
    await page.getByRole("button",{name:/Nail art/}).click();
    await page.getByRole("combobox",{name:/Profissional para Manicure/}).click();
    await page.getByRole("option",{name:"Sem preferência",exact:true}).click();
    await page.getByRole("combobox",{name:/Profissional para Nail art/}).click();
    await page.getByRole("option",{name:"Beatriz",exact:true}).click();
    await page.getByRole("region",{name:"Horários com profissionais atribuídos"}).getByRole("button").click();
    const schedule=page.getByTestId("appointment-service-schedule");
    await expect(schedule).toContainText("Ana");
    await expect(schedule).toContainText("Beatriz");
    await page.getByLabel("Nome *").fill("QA Flexível");
    await page.getByLabel("Telemóvel *").fill("912345678");
    await page.getByRole("button",{name: "Enviar pedido sem WhatsApp/SMS"}).click();
    await expect(page.getByRole("heading",{name:"Pedido enviado com sucesso!"})).toBeVisible();
    await expect(page.getByText(/Reserva temporária até/)).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width+1);
  }
  expect(sent).toBe(2);
});

test("receipt withdrawal requires confirmation and leaves the private reference out of the address", async ({page})=>{
  let withdrawn=false,calls=0;
  await page.route("**/api/appointment-receipts/inspect",async route=>{
    expect(route.request().postDataJSON()).toEqual({token:testReceipt.token});
    await route.fulfill({json:{reference:testReceipt.reference,status:withdrawn?"withdrawn":"pending",requestRevision:withdrawn?2:1,holdExpiresAt:"2030-06-01T10:00:00Z",
      location:{name:location.name,address:location.address,timeZone:location.timezone},startTime:"2030-06-01T09:00:00Z",
      services:[{name:"Manicure",professionalName:"Ana",startTime:"2030-06-01T09:00:00Z",durationMinutes:45,priceCents:2500}],proposalExpiresAt:null}});
  });
  await page.route("**/api/appointment-receipts/withdraw",async route=>{
    expect(route.request().postDataJSON()).toEqual({token:testReceipt.token,revision:1});calls++;withdrawn=true;
    await route.fulfill({json:{status:"withdrawn",reused:false}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto("/consultar-marcacao#ref="+testReceipt.token);
  await expect(page.getByRole("button",{name:"Desistir do pedido"})).toBeVisible();
  await expect(page).toHaveURL(/\/consultar-marcacao$/);
  await page.getByRole("button",{name:"Desistir do pedido"}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Voltar",exact:true}).click();
  expect(calls).toBe(0);
  await page.getByRole("button",{name:"Desistir do pedido"}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Confirmar desistência"}).click();
  await expect(page.getByRole("article").getByRole("status")).toHaveText("Desistência registada");
  await expect(page.getByRole("button",{name:"Desistir do pedido"})).toHaveCount(0);
  expect(calls).toBe(1);
});
