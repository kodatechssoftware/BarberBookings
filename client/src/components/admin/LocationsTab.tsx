import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, ExternalLink, MapPin, Pencil, Plus } from "lucide-react";
import type { ShopLocation } from "@shared/locations";
import { resolveLocationMapLinks } from "@shared/location-maps";
import { apiRequest } from "@/lib/queryClient";
import { queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useBusinessCopy } from "@/business/use-business-copy";

type LocationForm = {
  name: string;
  address: string;
  logoUrl: string;
  mapUrl: string;
  mapEmbedUrl: string;
  phone: string;
  email: string;
  timezone: string;
  isActive: boolean;
};

const emptyForm: LocationForm = {
  name: "",
  address: "",
  logoUrl: "",
  mapUrl: "",
  mapEmbedUrl: "",
  phone: "",
  email: "",
  timezone: "Europe/Lisbon",
  isActive: false,
};

export function LocationsTab({ maxLocations }: { maxLocations: number }) {
  const copy = useBusinessCopy().admin.locations;
  const { toast } = useToast();
  const [editing, setEditing] = useState<ShopLocation | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [form, setForm] = useState<LocationForm>(emptyForm);
  const hasCustomMapLinks = Boolean(form.mapUrl.trim() || form.mapEmbedUrl.trim());
  const { data: locations = [], isLoading } = useQuery<ShopLocation[]>({
    queryKey: ["/api/admin/locations"],
  });

  const openCreate = () => {
    setEditing(null);
    setForm({ ...emptyForm, timezone: locations.find((location) => location.isDefault)?.timezone ?? emptyForm.timezone });
    setOpen(true);
  };

  const openEdit = (location: ShopLocation) => {
    setEditing(location);
    setForm({
      name: location.name,
      address: location.address,
      logoUrl: location.logoUrl || "",
      mapUrl: location.mapUrl || "",
      mapEmbedUrl: location.mapEmbedUrl || "",
      phone: location.phone || "",
      email: location.email || "",
      timezone: location.timezone,
      isActive: location.isActive,
    });
    setOpen(true);
  };

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const path = editing ? `/api/admin/locations/${editing.id}` : "/api/admin/locations";
      await apiRequest(editing ? "PATCH" : "POST", path, form);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/admin/locations"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/account/locations"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/locations"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/locations?purpose=booking"] }),
      ]);
      setOpen(false);
      toast({
        title: editing ? "Localização atualizada" : "Localização criada",
        description: editing
          ? "As informações da localização foram guardadas."
          : "A localização foi criada como rascunho e está oculta dos clientes.",
      });
    } catch (error) {
      toast({
        title: "Não foi possível guardar",
        description: error instanceof Error ? error.message : "Tente novamente.",
        variant: "destructive",
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-foreground">Localizações</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{copy.description}</p>
        </div>
        <Button variant="brand" size="md" onClick={openCreate} disabled={locations.length >= maxLocations}>
          <Plus aria-hidden="true" className="mr-2 h-4 w-4" /> Nova localização
        </Button>
      </div>

      <Card variant="inset" density="compact">
        <CardHeader className="text-sm text-muted-foreground">
          {locations.length} de {maxLocations} localizações utilizadas neste plano.
        </CardHeader>
      </Card>

      {isLoading ? (
        <div role="status">
          <span className="sr-only">A carregar localizações...</span>
          <Skeleton className="h-36 rounded-panel" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {locations.map((location) => (
            <Card key={location.id} variant="panel">
              <CardHeader>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
                      <Building2 aria-hidden="true" className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle asChild className="break-words text-base leading-snug"><h3>{location.name}</h3></CardTitle>
                        {location.isDefault && <Badge variant="info">Principal</Badge>}
                        <Badge variant={location.isActive ? "success" : "secondary"}>
                          {location.isActive ? "Visível" : "Rascunho"}
                        </Badge>
                      </div>
                      <p className="mt-2 break-words text-sm leading-relaxed text-muted-foreground">{location.address}</p>
                    </div>
                  </div>
                  <Button variant="outline" size="sm" aria-label={`Editar ${location.name}`} onClick={() => openEdit(location)}>
                    <Pencil aria-hidden="true" className="mr-2 h-4 w-4" /> Editar
                  </Button>
                </div>
              </CardHeader>
              {(location.mapUrl || location.address.trim()) && (
                <CardContent>
                  <Button asChild variant="link" size="sm">
                    <a href={resolveLocationMapLinks(location).mapUrl} target="_blank" rel="noreferrer">
                      <MapPin aria-hidden="true" className="mr-1.5 h-4 w-4" /> Ver mapa <ExternalLink aria-hidden="true" className="ml-1.5 h-3.5 w-3.5" />
                    </a>
                  </Button>
                </CardContent>
              )}
            </Card>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={(nextOpen) => {
        if (!nextOpen && savingRef.current) return;
        setOpen(nextOpen);
      }}>
        <DialogContent size="lg" scroll="content" mobileViewportAware aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editing ? "Editar localização" : "Nova localização"}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nome da localização" className="sm:col-span-2">
                <Input id="location-name" controlSize="md" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={copy.namePlaceholder} maxLength={120} />
              </Field>
              <Field label="Morada completa" className="sm:col-span-2" help={hasCustomMapLinks
                ? "Esta localização usa ligações personalizadas. Para usar apenas a morada, reponha o mapa automático nas opções avançadas."
                : "O mapa e a ligação para o Google Maps são gerados automaticamente a partir desta morada. Confirme a localização no mapa depois de guardar."}>
                <Input id="location-address" controlSize="md" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} placeholder="Rua, número, código postal e localidade" maxLength={300} />
              </Field>
              <Field label="Logótipo da localização" className="sm:col-span-2" help="Utilize um caminho local iniciado por / ou um endereço HTTP(S).">
                <Input id="location-logo-url" controlSize="md" value={form.logoUrl} onChange={(event) => setForm({ ...form, logoUrl: event.target.value })} placeholder="Opcional — usa o logótipo principal quando vazio" maxLength={1000} />
              </Field>
              <Field label="Telefone">
                <Input id="location-phone" controlSize="md" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="Opcional" maxLength={40} />
              </Field>
              <Field label="Email">
                <Input id="location-email" controlSize="md" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="Opcional" maxLength={120} />
              </Field>
              <details className="min-w-0 rounded-panel border border-border p-4 sm:col-span-2">
                <summary className="cursor-pointer text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                  Opções avançadas do mapa{hasCustomMapLinks ? " — ligações personalizadas" : " (opcional)"}
                </summary>
                <div className="mt-4 space-y-4">
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Só precisa destas ligações se o Google Maps não localizar corretamente a entrada.
                    Cada campo vazio usa automaticamente a morada.
                  </p>
                  <Field label="Link do Google Maps">
                    <Input id="location-map-url" controlSize="md" value={form.mapUrl} onChange={(event) => setForm({ ...form, mapUrl: event.target.value })} placeholder="Opcional — gerado a partir da morada" maxLength={1000} />
                  </Field>
                  <Field label="Link de incorporação do mapa" help="No Google Maps, utilize Partilhar → Incorporar um mapa e copie apenas o endereço de «src».">
                    <Input id="location-map-embed" controlSize="md" value={form.mapEmbedUrl} onChange={(event) => setForm({ ...form, mapEmbedUrl: event.target.value })} placeholder="Opcional — https://www.google.com/maps/embed?..." maxLength={1000} />
                  </Field>
                  {hasCustomMapLinks && (
                    <Button type="button" variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => setForm({ ...form, mapUrl: "", mapEmbedUrl: "" })}>
                      Usar apenas a morada
                    </Button>
                  )}
                </div>
              </details>
              {editing && (
                <Field label="Visível no site" className="grid-cols-[1fr_auto] items-center rounded-panel border border-border p-4 sm:col-span-2 [&>p]:col-span-2" help="Mostra esta localização publicamente na secção de moradas.">
                  <Switch checked={form.isActive} disabled={editing.isDefault} onCheckedChange={(checked) => setForm({ ...form, isActive: checked })} />
                </Field>
              )}
            </div>
            <Button size="md" className="w-full" onClick={save} loading={saving} loadingLabel="A guardar..." disabled={!form.name.trim() || !form.address.trim()}>
              Guardar localização
            </Button>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}
