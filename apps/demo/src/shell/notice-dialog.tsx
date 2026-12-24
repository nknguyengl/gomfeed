'use client';

import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

import { sitePath } from '../i18n';
import { type Notice, useDemo } from './demo-context';

/** Says what the demo leaves out, with the way to the app that has it. */
export function NoticeDialog({ notice, open, onClose }: { notice: Notice; open: boolean; onClose: () => void }) {
  const { locale, text } = useDemo();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{text[notice].title}</DialogTitle>
          <DialogDescription>{text[notice].description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{text.appOnly.close}</DialogClose>
          <a href={sitePath(locale, '/download/')} className={buttonVariants()}>
            {text.appOnly.download}
          </a>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
