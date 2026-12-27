import { avatarSources } from "@/lib/avatar-sources";
import { PublicBookingLoading } from "@/components/PublicBookingLoading";
import { useEffect } from "react";
import { ArrowLeft, ChevronRight, Users } from "lucide-react";
import { Link } from "wouter";
import { useBusinessBranding } from "@/business/use-business-branding";
import { useLocations } from "@/hooks/use-locations";
import { useBeautyV2Features } from "@/hooks/use-beauty-v2";
import { usePublicTeamProfiles } from "@/hooks/use-team-profiles";
import { setActiveLocationId, useActiveLocationId } from "@/lib/location-context";
import { getProfessionalAvatar } from "@/lib/professional-presentation";

export default function TeamDirectory() {
  const branding = useBusinessBranding();
  const activeLocationId = useActiveLocationId();
  const { data: locations = [], isLoading: loadingLocations } = useLocations({ purpose: "booking" });
  const locationId = locations.find((location) => location.id === activeLocationId)?.id ?? locations.find((item) => item.isDefault)?.id ?? locations[0]?.id ?? null;
  useEffect(() => {
    if (activeLocationId !== locationId && locationId !== null) setActiveLocationId(locationId);
  }, [activeLocationId, locationId]);
  const { data: features, isLoading: loadingFeatures } = useBeautyV2Features({ enabled: locationId !== null, locationId });
  const { data: profiles = [], isLoading: loadingProfiles } = usePublicTeamProfiles({ enabled: features?.teamProfiles === true, locationId });
  const loading = loadingLocations || loadingFeatures || (features?.teamProfiles && loadingProfiles);

  if (loading) return <PublicBookingLoading title="Equipa" message="A carregar a equipa…" />;
  return <main className="min-h-screen bg-background text-foreground">
    <header className="border-b border-white/10"><div className="container mx-auto flex items-center justify-between px-4 py-4"><Link href="/#team" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary"><ArrowLeft className="h-4 w-4" /> Voltar ao site</Link><span className="text-sm font-semibold text-primary">{branding.shortName}</span></div></header>
    <section className="container mx-auto px-4 py-12 md:py-16">
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-primary">Equipa</p>
      <h1 className="mt-3 text-4xl font-bold text-foreground md:text-5xl">Conheça as nossas profissionais</h1>
      <p className="mt-4 max-w-2xl leading-relaxed text-foreground">Conheça a experiência, as especialidades e os serviços de cada profissional.</p>
      {!features?.teamProfiles || profiles.length === 0 ? <div className="mt-10 rounded-2xl border border-dashed border-border p-8 text-center"><Users className="mx-auto h-8 w-8 text-primary" /><h2 className="mt-3 font-bold text-foreground">Perfis ainda não disponíveis</h2><p className="mt-2 text-sm text-foreground">Consulte a equipa na página inicial.</p></div> : <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{profiles.map((profile) => {
        const hasProfessionalPhoto = Boolean(profile.avatar);
        return <article key={profile.slug}>
          <Link href={`/equipa/${profile.slug}`} aria-labelledby={`professional-${profile.slug}`}
            className="group block h-full overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            <img {...avatarSources(getProfessionalAvatar(profile, branding), "directory")} src={getProfessionalAvatar(profile, branding)} alt={hasProfessionalPhoto ? `Fotografia de ${profile.name}` : `Identidade visual de ${branding.shortName}`}
              className={`aspect-[4/3] w-full bg-background/50 ${hasProfessionalPhoto ? "object-cover object-top" : "object-contain p-6"}`} />
            <div className="p-4 sm:p-5">
              <h2 id={`professional-${profile.slug}`} className="flex items-start justify-between gap-2 break-words text-xl font-bold text-foreground group-hover:text-primary group-focus-visible:text-primary">
                <span className="min-w-0 break-words">{profile.name}</span><ChevronRight className="mt-1 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              </h2>
              <p className="mt-1 break-words text-xs font-semibold uppercase tracking-widest text-primary">{profile.specialty}</p>
              {profile.bio && <p className="mt-3 line-clamp-3 text-sm leading-relaxed text-foreground">{profile.bio}</p>}
            </div>
          </Link>
        </article>;
      })}</div>}
    </section>
  </main>;
}
