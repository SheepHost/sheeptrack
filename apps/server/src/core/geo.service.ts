import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import maxmind, { type CountryResponse, type Reader } from 'maxmind';
import { config } from '../config.js';

/** IP → ISO country from a local .mmdb (optional). Callers drop the IP right after (SEC-04). */
@Injectable()
export class GeoService implements OnModuleInit {
  private reader?: Reader<CountryResponse>;

  async onModuleInit() {
    if (!config.geoipDbPath) return;
    try {
      this.reader = await maxmind.open<CountryResponse>(config.geoipDbPath);
    } catch (err) {
      new Logger('GeoService').warn(`GeoIP database not loaded: ${(err as Error).message}`);
    }
  }

  country(ip: string | undefined): string | undefined {
    if (!ip || !this.reader) return undefined;
    try {
      return this.reader.get(ip.replace(/^::ffff:/, ''))?.country?.iso_code;
    } catch {
      return undefined;
    }
  }
}
