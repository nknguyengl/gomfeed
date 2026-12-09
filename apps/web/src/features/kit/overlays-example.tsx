'use client';

import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';

/** A toast and a sheet, as the screens raise them. */
export function OverlaysExample() {
  const t = useTranslations();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" onClick={() => toast(t('kit.overlays.toastMessage'))}>
        {t('kit.overlays.toast')}
      </Button>
      <Sheet>
        <SheetTrigger render={<Button variant="outline" />}>{t('kit.overlays.openSheet')}</SheetTrigger>
        {/* The generated close button has an English label, so the sheet brings its own. */}
        <SheetContent showCloseButton={false}>
          <SheetHeader>
            <SheetTitle>{t('kit.overlays.sheetTitle')}</SheetTitle>
            <SheetDescription>{t('kit.overlays.sheetDescription')}</SheetDescription>
          </SheetHeader>
          <SheetClose render={<Button variant="ghost" size="icon" className="absolute top-3 right-3" aria-label={t('common.close')} />}>
            <XIcon aria-hidden />
          </SheetClose>
          <SheetFooter>
            <SheetClose render={<Button variant="outline" />}>{t('common.cancel')}</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
