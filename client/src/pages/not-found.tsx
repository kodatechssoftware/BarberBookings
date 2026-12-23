import { ArrowLeft, CalendarDays } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button-custom";
import { useBusinessBranding } from "@/business/use-business-branding";

export default function NotFound() {
  const shopBranding = useBusinessBranding();
  return (
    <main className="grid min-h-screen place-items-center bg-background px-5 py-10 text-center font-body text-foreground">
      <div className="w-full max-w-lg">
        <img src={shopBranding.logoUrl} alt={shopBranding.name} className="mx-auto mb-6 h-24 max-w-full object-contain" />
        <p className="text-sm font-semibold uppercase tracking-widest text-foreground">Erro 404</p>
        <h1 className="mt-2 font-display text-3xl font-bold sm:text-4xl">Página não encontrada</h1>
        <p className="mt-4">A página que procura pode ter mudado de endereço ou já não estar disponível.</p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Button asChild variant="outline" className="min-h-11 gap-2 [&_svg]:size-4">
            <Link href="/"><ArrowLeft aria-hidden="true" />Página inicial</Link>
          </Button>
          <Button asChild variant="gold" className="min-h-11 gap-2 [&_svg]:size-4">
            <Link href="/booking"><CalendarDays aria-hidden="true" />Fazer marcação</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
