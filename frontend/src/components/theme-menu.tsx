import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, Palette } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { THEMES, isDark, setTheme, useTheme, type ThemeId } from '@/lib/theme';

/** Theme picker. `night` for dark chrome (masthead), day otherwise (sign-in page). */
export function ThemeMenu({ tone = 'night' }: { tone?: 'day' | 'night' }) {
  const theme = useTheme();
  const night = tone === 'night';
  const name = THEMES.find((t) => t.id === theme)?.name;

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button size="sm" variant={night ? 'night-ghost' : 'ghost'} aria-label={`Theme: ${name}. Change theme`}>
          <Palette aria-hidden />
          <span className="hidden lg:inline">{name}</span>
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          sideOffset={6}
          className={cn(
            'menu-pop z-50 min-w-[15rem] rounded-md p-1 shadow-pop animate-pop',
            night ? 'night border border-night-line bg-night-2 text-night-ink' : 'border border-line bg-surface text-ink',
          )}
        >
          <Menu.Label className={cn('px-2.5 pb-1 pt-1.5 text-xs font-medium', night ? 'text-night-ink-2' : 'text-ink-2')}>Theme</Menu.Label>
          <Menu.RadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemeId)}>
            {THEMES.map((t) => (
              <Menu.RadioItem
                key={t.id}
                value={t.id}
                className={cn(
                  'flex cursor-default select-none items-center gap-3 rounded-md px-2.5 py-2 text-sm outline-none',
                  night ? 'data-[highlighted]:bg-night-3' : 'data-[highlighted]:bg-surface-2',
                )}
              >
                <span className="flex shrink-0 -space-x-1.5" aria-hidden>
                  {t.swatch.map((c) => (
                    <span
                      key={c}
                      className={cn(
                        'h-4 w-4 border border-white/20 ring-1 ring-black/25',
                        isDark(t.id) ? 'rounded-[3px]' : 'rounded-full',
                      )}
                      style={{ background: c }}
                    />
                  ))}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{t.name}</span>
                  <span className={cn('block text-xs', night ? 'text-night-ink-2' : 'text-ink-2')}>{t.note}</span>
                </span>
                <Menu.ItemIndicator>
                  <Check className="h-4 w-4" aria-hidden />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
