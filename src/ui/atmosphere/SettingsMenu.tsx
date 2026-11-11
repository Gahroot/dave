import { ActionIcon, Popover, SegmentedControl, Stack, Switch, Text } from "@mantine/core";
import { SlidersHorizontal } from "lucide-react";
import { useUiPrefs, writePrefs } from "./prefs.ts";
import { celebrate } from "./celebrate.ts";

/** Header popover: Sounds (off by default) and Motion full/calm. Stored on this device only. */
export function SettingsMenu() {
  const prefs = useUiPrefs();
  return <Popover width={260} position="bottom-end" withArrow shadow="md">
    <Popover.Target><ActionIcon variant="subtle" color="dark" size={36} aria-label="Look and sound settings" className="settings-trigger"><SlidersHorizontal size={18} aria-hidden="true" /></ActionIcon></Popover.Target>
    <Popover.Dropdown>
      <Stack gap="sm">
        <Switch label="Sounds" description="A soft chime when you finish things." checked={prefs.sounds} onChange={e => { const sounds = e.currentTarget.checked; writePrefs({ ...prefs, sounds }); if (sounds) celebrate("generic", "Sounds on. Ding!"); }} />
        <div>
          <Text size="sm" fw={500} id="motion-pref-label">Motion</Text>
          <SegmentedControl fullWidth size="xs" aria-labelledby="motion-pref-label" value={prefs.motion} onChange={v => writePrefs({ ...prefs, motion: v === "calm" ? "calm" : "full" })} data={[{ value: "full", label: "Full" }, { value: "calm", label: "Calm" }]} />
        </div>
        <Text size="xs" c="dimmed">Saved on this device only. Your system's reduced motion setting always wins.</Text>
      </Stack>
    </Popover.Dropdown>
  </Popover>;
}
