import { useEffect, useState } from "react";
import { Search, Plus } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { FilterBar } from "@/components/ui/filter-bar";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { RadioCardGroup, RadioCard, RadioCardIndicator } from "@/components/ui/radio-card";
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { PendingOverlay } from "@/components/ui/pending-overlay";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell, TableCaption } from "@/components/ui/table";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { useToast } from "@/hooks/use-toast";

export default function UiKit() {
  const [theme, setTheme] = useState(document.documentElement.dataset.brandTheme ?? "classic-gold");
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [checked, setChecked] = useState<boolean | "indeterminate">("indeterminate");
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(0);
  const { toast } = useToast();
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.dataset.brandTheme;
    return () => { if (previous) root.dataset.brandTheme = previous; else delete root.dataset.brandTheme; };
  }, []);
  useEffect(() => { document.documentElement.dataset.brandTheme = theme; }, [theme]);
  useEffect(() => {
    const root = document.documentElement;
    const values = { "--action": "215 70% 38%", "--action-hover": "215 70% 30%", "--action-foreground": "0 0% 100%", "--control-radius": "1rem", "--font-body": "system-ui, sans-serif" };
    const previous = Object.keys(values).map(key => [key, root.style.getPropertyValue(key)]);
    if (custom) Object.entries(values).forEach(([key, value]) => root.style.setProperty(key, value));
    return () => previous.forEach(([key, value]) => { if (value) root.style.setProperty(key, value); else root.style.removeProperty(key); });
  }, [custom]);

  return <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 text-foreground">
    <header className="space-y-3">
      <p className="text-sm font-semibold text-action-link">Desenvolvimento · UI Kit</p>
      <h1 className="text-4xl">Componentes e temas</h1>
      <p className="max-w-3xl text-muted-foreground">Use Tab, setas, Enter e Escape para testar os controlos. Hover e foco são estados reais. Esta página não guarda dados.</p>
      <div className="flex flex-wrap items-end gap-4">
        <Select value={theme} onValueChange={setTheme}>
          <Field label="Tema" className="w-60"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field>
          <SelectContent><SelectItem value="classic-gold">Classic gold</SelectItem><SelectItem value="beauty-clean">Beauty clean</SelectItem><SelectItem value="barber-pole">Barber pole</SelectItem></SelectContent>
        </Select>
        <div className="flex h-11 items-center gap-3"><Switch id="custom-theme" checked={custom} onCheckedChange={setCustom} /><Label htmlFor="custom-theme">Personalizar ação, fonte e raio</Label></div>
      </div>
    </header>
    <Card><CardHeader><CardTitle asChild><h2>Ações</h2></CardTitle><CardDescription>Variantes, tamanhos e estados partilham o mesmo contrato.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="flex flex-wrap gap-3">{(["primary", "secondary", "outline", "ghost", "destructive", "brand", "link"] as const).map(variant => <Button key={variant} variant={variant} size="md">{variant}</Button>)}</div>
      <div className="flex flex-wrap items-center gap-3">{(["sm", "md", "lg"] as const).map(size => <Button key={size} size={size} variant="outline">Tamanho {size}</Button>)}<IconButton label="Adicionar" variant="outline"><Plus className="h-5 w-5" /></IconButton><IconButton label="Pesquisar" size="sm"><Search className="h-4 w-4" /></IconButton></div>
      <div className="flex flex-wrap gap-3"><Button disabled>Indisponível</Button><Button loading loadingLabel="A guardar…">Guardar alterações</Button><Button asChild disabled><a href="#disabled-navigation">Ligação desativada</a></Button></div>
    </CardContent></Card>
    <div className="grid gap-6 md:grid-cols-2">
      <Card><CardHeader><CardTitle asChild><h2>Campos e validação</h2></CardTitle></CardHeader><CardContent>
        <form className="space-y-4" noValidate onSubmit={event => { event.preventDefault(); setSubmitted(true); setSaved(Boolean(name.trim())); }}>
          <Field label="Nome de exemplo" help="O valor e a validação pertencem ao formulário." error={submitted && !name.trim() ? "Introduza um nome." : undefined} required>
            <Input controlSize="md" placeholder="Nome completo" value={name} onChange={event => { setName(event.target.value); setSaved(false); }} />
          </Field>
          <Field label="Notas"><Textarea placeholder="Texto livre" /></Field>
          <Field label="Só de leitura"><Input readOnly value="Pode copiar este valor" controlSize="md" /></Field>
          <Field label="Desativado"><Input disabled value="Valor indisponível" controlSize="md" /></Field>
          <Select defaultValue="pt"><Field label="Idioma"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field><SelectContent><SelectItem value="pt">Português</SelectItem><SelectItem value="en">English</SelectItem><SelectItem disabled value="fr">Français (indisponível)</SelectItem></SelectContent></Select>
          <Button type="submit" size="md">Validar exemplo</Button>
          {saved && <Alert variant="success" role="status">Exemplo validado. Nenhum pedido enviado.</Alert>}
        </form>
      </CardContent></Card>
      <Card variant="panel" density="compact"><CardHeader><CardTitle asChild><h2>Seleção e feedback</h2></CardTitle></CardHeader><CardContent className="space-y-6">
        <div className="flex items-center gap-3"><Checkbox id="mixed-example" checked={checked} onCheckedChange={setChecked} /><Label htmlFor="mixed-example">Seleção parcial</Label></div>
        <RadioGroup defaultValue="one" aria-label="Opção de exemplo"><div className="flex items-center gap-3"><RadioGroupItem id="one" value="one" /><Label htmlFor="one">Primeira opção</Label></div><div className="flex items-center gap-3"><RadioGroupItem id="two" value="two" /><Label htmlFor="two">Segunda opção</Label></div></RadioGroup>
        <div className="flex items-center gap-3"><Switch id="enabled-example" defaultChecked /><Label htmlFor="enabled-example">Ativado</Label><Switch aria-label="Opção desativada" disabled /></div>
        <div className="flex flex-wrap gap-2">{(["default", "secondary", "outline", "success", "warning", "danger", "info"] as const).map(variant => <Badge key={variant} variant={variant}>{variant}</Badge>)}</div>
        {(["destructive", "warning", "info", "success"] as const).map(variant => <Alert key={variant} variant={variant}>Mensagem {variant}</Alert>)}
        <div className="flex items-center gap-3"><Spinner label="A carregar exemplo" /><Skeleton className="h-5 w-40" /></div>
      </CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle asChild><h2>Navegação e filtros</h2></CardTitle><CardDescription>Separadores mostram painéis; a escolha de vista mantém sempre uma opção selecionada.</CardDescription></CardHeader><CardContent className="space-y-6">
      <Tabs defaultValue="summary">
        <TabsList overflow="scroll" aria-label="Navegação de exemplo">
          <TabsTrigger value="summary">Resumo</TabsTrigger>
          <TabsTrigger value="details">Detalhes do exemplo</TabsTrigger>
          <TabsTrigger value="disabled" disabled>Relatórios indisponíveis</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">Painel de resumo</TabsContent>
        <TabsContent value="details">Painel de detalhes</TabsContent>
      </Tabs>
      <FilterBar label="Filtros de exemplo">
        <SegmentedControl defaultValue="day" aria-label="Período de exemplo" className="flex-wrap">
          <SegmentedControlItem value="day">Dia</SegmentedControlItem>
          <SegmentedControlItem value="upcoming">Próximas</SegmentedControlItem>
          <SegmentedControlItem value="disabled" disabled>Indisponível</SegmentedControlItem>
        </SegmentedControl>
      </FilterBar>
    </CardContent></Card>
    <Card><CardHeader><CardTitle asChild><h2>Diálogos e composições</h2></CardTitle></CardHeader><CardContent className="space-y-6">
      <RadioCardGroup defaultValue="compact" aria-label="Apresentação" className="grid gap-3 sm:grid-cols-2">
        <RadioCard value="compact"><span className="block font-semibold">Compacta</span><span className="block text-sm text-muted-foreground">Para informação operacional.</span></RadioCard>
        <RadioCard value="comfortable"><span className="block font-semibold">Confortável</span><span className="block text-sm text-muted-foreground">Mais espaço para leitura.</span></RadioCard>
      </RadioCardGroup>
      <RadioCardGroup defaultValue="first" aria-label="Cartões com imagem" className="grid-cols-1 sm:grid-cols-2">
        {["first", "second"].map((value, index) => <RadioCard key={value} value={value} variant="media" className="relative">
          <span aria-hidden="true" className="block h-20 bg-muted" />
          <span className="block p-4 font-medium">Exemplo com imagem {index + 1}</span>
          <RadioCardIndicator className="absolute right-3 top-3" />
        </RadioCard>)}
      </RadioCardGroup>
      <div className="flex flex-wrap gap-3">
        <Dialog><DialogTrigger asChild><Button type="button" size="md">Abrir diálogo</Button></DialogTrigger>
          <DialogContent size="md" scroll="body" mobileViewportAware closeLabel="Fechar exemplo">
            <DialogHeader><DialogTitle>Exemplo de diálogo</DialogTitle><DialogDescription>O cabeçalho e as ações ficam visíveis enquanto o corpo pode deslocar-se.</DialogDescription></DialogHeader>
            <DialogBody className="space-y-4"><Field label="Campo no diálogo"><Input controlSize="md" /></Field>
              <Select defaultValue="one"><Field label="Escolha no diálogo"><SelectTrigger controlSize="md"><SelectValue /></SelectTrigger></Field><SelectContent><SelectItem value="one">Primeira</SelectItem><SelectItem value="two">Segunda</SelectItem></SelectContent></Select>
              <p className="text-muted-foreground">Teste Tab, Shift+Tab e Escape, incluindo o seletor dentro do diálogo.</p>
            </DialogBody>
            <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Concluir exemplo</Button></DialogClose></DialogFooter>
          </DialogContent>
        </Dialog>
        <Popover><PopoverTrigger asChild><Button variant="outline" size="md">Abrir popover</Button></PopoverTrigger><PopoverContent><Field label="Pesquisa no popover"><Input /></Field></PopoverContent></Popover>
        <Tooltip><TooltipTrigger asChild><IconButton label="Ajuda de pesquisa" variant="outline"><Search className="h-5 w-5" /></IconButton></TooltipTrigger><TooltipContent>Pesquisa por nome</TooltipContent></Tooltip>
        <ConfirmAction title="Confirmar exemplo" description="Esta confirmação apenas incrementa o contador de demonstração." intent="destructive" onConfirm={() => setConfirmed(value => value + 1)}><Button variant="outline">Pedir confirmação</Button></ConfirmAction>
        <Button variant="outline" onClick={() => toast({ title: "Notificação de exemplo", description: "Pode fechar esta mensagem com o botão identificado." })}>Mostrar notificação</Button>
      </div>
      <p className="text-sm text-muted-foreground">Confirmações: <output aria-label="Número de confirmações">{confirmed}</output></p>
      <div className="flex items-center gap-3"><Switch id="pending-example" checked={pending} onCheckedChange={setPending} /><Label htmlFor="pending-example">Simular operação pendente</Label></div>
      <div className="relative min-h-40 rounded-panel border border-border p-4"><Button disabled={pending} variant="outline">Ação na região</Button><PendingOverlay active={pending} label="A processar exemplo…" /></div>
      <Table><TableCaption>Exemplo sem ordenação ou paginação implícita.</TableCaption><TableHeader><TableRow><TableHead scope="col">Serviço</TableHead><TableHead scope="col">Estado</TableHead><TableHead scope="col" className="text-right">Valor</TableHead></TableRow></TableHeader><TableBody><TableRow><TableCell>Serviço de exemplo</TableCell><TableCell><Badge variant="success">Ativo</Badge></TableCell><TableCell className="text-right tabular-nums">12,34 €</TableCell></TableRow></TableBody></Table>
    </CardContent></Card>
    <Card variant="inset"><CardHeader><CardTitle asChild><h2>Tokens visuais</h2></CardTitle></CardHeader><CardContent className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{["background", "card", "action", "selected"].map(token => <div key={token} className="space-y-2"><div className="h-16 rounded-control border border-border" style={{ background: `hsl(var(--${token === "selected" ? "selection" : token}))` }} /><code>{token}</code></div>)}</div>
      <p className="font-display text-3xl">Playfair · títulos de página</p><p className="text-base">DM Sans · leitura e controlos</p><p className="text-sm text-muted-foreground">Texto secundário e ajuda · 14 / 20</p>
      <div className="flex flex-wrap items-end gap-4">{[1, 2, 3, 4, 6, 8].map(step => <div key={step}><div className="bg-action" style={{ width: `var(--space-${step})`, height: `var(--space-${step})` }} /><code>space-{step}</code></div>)}</div>
    </CardContent></Card>
  </main>;
}
