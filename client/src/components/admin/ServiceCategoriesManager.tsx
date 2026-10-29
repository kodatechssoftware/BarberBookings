import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import type { ServiceCategoryWithCount } from "@shared/routes";
import { Button, IconButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useBusinessCopy } from "@/business/use-business-copy";
import { formatBusinessCopy } from "@shared/business/copy/types";

type Props = {
  categories: ServiceCategoryWithCount[];
  isLoading: boolean;
  isError: boolean;
};

export function ServiceCategoriesManager({ categories, isLoading, isError }: Props) {
  const { toast } = useToast();
  const adminCopy = useBusinessCopy().admin;
  const copy = adminCopy.categories;
  const [isManagerOpen, setIsManagerOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingActionRef = useRef<string | null>(null);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/service-categories"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/services"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] }),
    ]);
  };

  const runAction = async (key: string, action: () => Promise<void>, successMessage: string) => {
    if (pendingActionRef.current) return;
    pendingActionRef.current = key;
    setPendingAction(key);
    try {
      await action();
      await refresh();
      toast({ title: adminCopy.common.successTitle, description: successMessage });
    } catch (error: any) {
      toast({
        title: adminCopy.common.errorTitle,
        description: error?.message || copy.updateError,
        variant: "destructive",
      });
    } finally {
      pendingActionRef.current = null;
      setPendingAction(null);
    }
  };

  const createCategory = async () => {
    const name = newName.trim();
    if (!name) return;
    await runAction("create", async () => {
      await apiRequest("POST", "/api/service-categories", { name });
      setNewName("");
    }, copy.created);
  };

  const saveName = async (category: ServiceCategoryWithCount) => {
    const name = editingName.trim();
    if (!name || name === category.name) return;
    await runAction(`rename-${category.id}`, async () => {
      await apiRequest("PATCH", `/api/service-categories/${category.id}`, { name });
      setEditingId(null);
      setEditingName("");
    }, copy.renamed);
  };

  const closeEditDialog = () => {
    setEditingId(null);
    setEditingName("");
  };

  const moveCategory = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= categories.length) return;
    const orderedIds = categories.map((category) => category.id);
    [orderedIds[index], orderedIds[target]] = [orderedIds[target], orderedIds[index]];
    await runAction("reorder", async () => {
      await apiRequest("PUT", "/api/service-categories/order", { categoryIds: orderedIds });
    }, copy.reordered);
  };

  return (
    <Dialog
      open={isManagerOpen}
      onOpenChange={(open) => {
        if (!open && pendingActionRef.current) return;
        setIsManagerOpen(open);
        if (!open) {
          setNewName("");
          closeEditDialog();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full gap-2 sm:w-auto">
          <Tags className="h-4 w-4" />
          {copy.manage}
        </Button>
      </DialogTrigger>
      <DialogContent size="lg" scroll="body" className="max-h-[85vh]">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>
            {copy.description}
          </DialogDescription>
        </DialogHeader>

        <DialogBody data-testid="service-categories-manager">
          {isLoading && (
            <div role="status" aria-label={copy.loadingAria} className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" />
              {copy.loading}
            </div>
          )}

          {isError ? (
            <Alert variant="destructive" role="alert">{copy.loadError}</Alert>
          ) : (
            <>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <Field label={copy.newNameAria} className="min-w-0 flex-1">
                  <Input
                    controlSize="md"
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void createCategory();
                      }
                    }}
                    maxLength={80}
                    placeholder={copy.newPlaceholder}
                  />
                </Field>
                <Button
                  variant="outline"
                  size="md"
                  loading={pendingAction === "create"}
                  className="gap-2"
                  disabled={!newName.trim() || pendingAction !== null || isLoading || isError}
                  onClick={() => void createCategory()}
                >
                  <Plus aria-hidden="true" className="h-4 w-4" />
                  {copy.create}
                </Button>
              </div>

              {categories.length > 0 ? (
                <div className="mt-4 space-y-2">
                  {categories.map((category, index) => (
                    <div
                      key={category.id}
                      className="flex flex-col gap-3 rounded-panel border border-border bg-background p-3 lg:flex-row lg:items-center"
                      data-testid={`service-category-${category.id}`}
                    >
                      <div className="min-w-0 flex-1">
                        <span className="block font-medium text-foreground">{category.name}</span>
                        <span className="text-xs text-muted-foreground">{formatBusinessCopy(copy.serviceCount, {
                          count: category.serviceCount,
                          label: category.serviceCount === 1 ? copy.serviceCountSingular : copy.serviceCountPlural,
                        })}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-2"
                          disabled={pendingAction !== null}
                          onClick={() => {
                            setEditingId(category.id);
                            setEditingName(category.name);
                          }}
                          aria-label={formatBusinessCopy(copy.editAria, { name: category.name })}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {copy.edit}
                        </Button>
                        <IconButton
                          variant="outline"
                          size="sm"
                          disabled={index === 0 || pendingAction !== null}
                          onClick={() => void moveCategory(index, -1)}
                          title={copy.moveUp}
                          label={formatBusinessCopy(copy.moveUpAria, { name: category.name })}
                        >
                          <ChevronUp className="h-4 w-4" />
                        </IconButton>
                        <IconButton
                          variant="outline"
                          size="sm"
                          disabled={index === categories.length - 1 || pendingAction !== null}
                          onClick={() => void moveCategory(index, 1)}
                          title={copy.moveDown}
                          label={formatBusinessCopy(copy.moveDownAria, { name: category.name })}
                        >
                          <ChevronDown className="h-4 w-4" />
                        </IconButton>
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Switch
                            checked={category.isActive}
                            disabled={pendingAction !== null}
                            aria-label={formatBusinessCopy(
                              category.isActive ? copy.deactivateAria : copy.activateAria,
                              { name: category.name },
                            )}
                            onCheckedChange={(isActive) => void runAction(`toggle-${category.id}`, async () => {
                              await apiRequest("PATCH", `/api/service-categories/${category.id}`, { isActive });
                            }, isActive ? copy.activated : copy.deactivated)}
                          />
                          {category.isActive ? copy.active : copy.inactive}
                        </label>
                        <ConfirmAction
                          title={formatBusinessCopy(copy.deleteTitle, { name: category.name })}
                          description={copy.deleteDescription}
                          cancelLabel={adminCopy.common.cancel}
                          confirmLabel={copy.deleteAction}
                          intent="destructive"
                          onConfirm={() => runAction(`delete-${category.id}`, async () => {
                            await apiRequest("DELETE", `/api/service-categories/${category.id}`);
                          }, copy.deleted)}
                        >
                          <IconButton variant="ghost" size="sm" className="text-feedback-danger" label={formatBusinessCopy(copy.deleteAria, { name: category.name })}>
                            <Trash2 className="h-4 w-4" />
                          </IconButton>
                        </ConfirmAction>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                !isLoading && <p className="mt-4 text-sm text-muted-foreground">{copy.empty}</p>
              )}

              {categories.map((category) => (
                <Dialog
                  key={`edit-${category.id}`}
                  open={editingId === category.id}
                  onOpenChange={(open) => {
                    if (!open) closeEditDialog();
                  }}
                >
                  <DialogContent size="sm">
                    <DialogHeader>
                      <DialogTitle>{copy.editTitle}</DialogTitle>
                      <DialogDescription className="sr-only">
                        {copy.editDescription}
                      </DialogDescription>
                    </DialogHeader>
                    <form
                      className="space-y-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void saveName(category);
                      }}
                    >
                      <Field label={copy.nameLabel}>
                        <Input
                          controlSize="md"
                          id={`service-category-name-${category.id}`}
                          value={editingName}
                          onChange={(event) => setEditingName(event.target.value)}
                          maxLength={80}
                          required
                          autoFocus
                        />
                      </Field>
                      <DialogFooter>
                        <Button type="button" variant="outline" size="md" onClick={closeEditDialog}>
                          {adminCopy.common.cancel}
                        </Button>
                        <Button
                          type="submit"
                          variant="primary"
                          size="md"
                          loading={pendingAction === `rename-${category.id}`}
                          disabled={
                            !editingName.trim()
                            || editingName.trim() === category.name
                            || pendingAction !== null
                          }
                        >
                          {copy.save}
                        </Button>
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
              ))}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
