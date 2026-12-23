import { expect, test } from "@playwright/test";

test("publishes the privacy policy and links it from the public site", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Política de Privacidade" }).click();

  await expect(page).toHaveURL(/\/privacidade$/);
  await expect(page.getByRole("heading", { name: "Política de Privacidade" })).toBeVisible();
  await expect(page.getByText("Como Baptista Barber Shop trata e protege os seus dados pessoais")).toBeVisible();
  await expect(page.getByText(/rascunho|não publicar|\[pendente\]/i)).toHaveCount(0);
  await expect(page.getByText(/Responsável pelo tratamento:\s*Baptista Barber Shop\./)).toBeVisible();
  await expect(page.getByText(/Morada:\s*R\. Cmte\. Agatão Lança 28, 4640-142 Baião, Portugal\./)).toBeVisible();
  await expect(page.getByRole("link", { name: "+351 916 852 841" }).first()).toHaveAttribute("href", "tel:+351916852841");
  await expect(page.getByText(/Subcontratante tecnológico:\s*KodaTechs\./)).toBeVisible();
  await expect(page.getByText("Não utiliza os dados dos clientes para finalidades próprias.", { exact: false })).toBeVisible();
  await expect(page.getByText("anonimização após 24 meses", { exact: false })).toBeVisible();
  await expect(page.getByText("backups operacionais: 14 dias", { exact: false })).toBeVisible();
  await expect(page.getByText("guardada neste browser: remoção automática após 30 dias", { exact: false })).toBeVisible();
  await expect(page.getByText("payloads e respostas técnicas de notificações", { exact: false })).toHaveCount(0);
  await expect(page.getByText("registos de auditoria: 24 meses", { exact: false })).toHaveCount(0);
  await expect(page.getByText("GitHub Actions")).toHaveCount(0);
  const policy = page.getByRole("article");
  for (const text of [
    "WhatsApp, SMS e email", "Confirmar e receber notificações", "Confirmar sem WhatsApp/SMS",
    "não incluem publicidade", "retirar a autorização", "essa recusa prevalece",
    "BulkGate (TOPefekt s.r.o.)", "12 meses para o histórico de mensagens", "fora do Espaço Económico Europeu",
    "Meta / WhatsApp", "Resend", "Cloudflare",
  ]) {
    await expect(policy).toContainText(text);
  }
});

test("shows a privacy notice in booking and removes health-data suggestions", async ({ page }) => {
  const requestedDate = new Date();
  requestedDate.setDate(requestedDate.getDate() + 7);
  const date = [
    requestedDate.getFullYear(),
    String(requestedDate.getMonth() + 1).padStart(2, "0"),
    String(requestedDate.getDate()).padStart(2, "0"),
  ].join("-");
  await page.goto(`/book?barberId=1&serviceId=1&date=${date}&time=10:00`);
  const privacy = page.getByRole("link", { name: "Política de Privacidade" });
  await expect(privacy).toBeVisible();
  await expect(privacy).toHaveAttribute("href", "/privacidade");
  await expect(privacy).toHaveAttribute("rel", /noreferrer/);

  const source = await page.locator("body").innerText();
  expect(source).not.toContain("alergias");
});
