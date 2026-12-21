// National public holidays in Portugal (Labour Code, article 234).
// These labels are informational. Availability remains controlled by shop hours.
const fixedHolidays: Readonly<Record<string, string>> = {
  "01-01": "Ano Novo",
  "04-25": "Dia da Liberdade",
  "05-01": "Dia do Trabalhador",
  "06-10": "Dia de Portugal",
  "08-15": "Assunção de Nossa Senhora",
  "10-05": "Implantação da República",
  "11-01": "Todos os Santos",
  "12-01": "Restauração da Independência",
  "12-08": "Imaculada Conceição",
  "12-25": "Natal",
};

// Gregorian computus. UTC arithmetic avoids daylight-saving shifts.
function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const offset = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(offset / 31) - 1, offset % 31 + 1));
}

export function getPortugueseHoliday(dateKey: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return undefined;
  const year = Number(dateKey.slice(0, 4));
  const fixed = fixedHolidays[dateKey.slice(5)];
  if (fixed) return fixed;
  const easter = easterSunday(year).getTime();
  const day = 86_400_000;
  const offsets = [{ days: -2, name: "Sexta-feira Santa" }, { days: 0, name: "Páscoa" },
    { days: 60, name: "Corpo de Deus" }];
  return offsets.find((item) => new Date(easter + item.days * day).toISOString().slice(0, 10) === dateKey)?.name;
}
