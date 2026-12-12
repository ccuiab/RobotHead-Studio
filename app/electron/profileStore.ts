import { readFile } from "node:fs/promises";
import {
  addressCommand, defaults, loadProfileData, mappingChanged, profileWarning, validProfile,
  type Profile, type ProfileData,
} from "../shared/hardware";

// Importing a legacy file also latches review across drawer and renderer reloads.
export class ProfileStore {
  private current?: ProfileData;
  applied?: Profile;

  constructor(private file: string, private write: (file: string, profile: Profile) => Promise<void>) {}

  private async read(file: string) {
    return loadProfileData(JSON.parse(await readFile(file, "utf8")));
  }

  async load() {
    if (this.current) return this.current;
    let data: ProfileData;
    try {
      data = await this.read(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      data = loadProfileData(defaults());
    }
    if (!this.current) {
      this.current = data;
      if (!data.needsReview) this.applied = data.profile;
    }
    return this.current;
  }

  async import(file: string) {
    const data = await this.read(file);
    if (data.needsReview) this.current = data;
    return data;
  }

  requireConfirmed() {
    if (!this.applied || !this.current || this.current.needsReview) throw Error(profileWarning);
    return this.applied;
  }

  async remember(profile: Profile) {
    const data = loadProfileData(profile);
    if (data.needsReview) throw Error(profileWarning);
    await this.write(this.file, data.profile);
    this.applied = data.profile;
    this.current = data;
    return data;
  }
}

interface ProfileSerial {
  readonly connected: boolean;
  send(lines: string[]): Promise<void>;
  disconnect(): Promise<void>;
}

// Change the hardware routing while locked, then publish the new applied profile.
export async function rememberHardwareProfile(profiles: ProfileStore, serial: ProfileSerial, profile: Profile) {
  const next = validProfile(profile);
  const previous = profiles.applied;
  const remap = serial.connected && (!previous || mappingChanged(previous, next));
  try {
    if (remap) {
      await serial.send(["STOP"]);
      if (!previous || addressCommand(previous) !== addressCommand(next))
        await serial.send([addressCommand(next)]);
    }
    return await profiles.remember(next);
  } catch (error) {
    if (remap) await serial.disconnect();
    throw error;
  }
}
