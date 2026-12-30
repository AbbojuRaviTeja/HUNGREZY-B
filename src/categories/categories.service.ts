import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TAXONOMY_LIST_KEYS, taxonomyListKey } from '../cache/cache-keys.js';
import { slugify } from '../common/slug.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type TaxonomyKind = 'category' | 'cuisine';

export interface TaxonomyEntry {
  id: number;
  name: string;
  slug: string;
  restaurantCount: number;
}

const listKey = taxonomyListKey;

/**
 * Categories and cuisines: shared reference data read on every search page
 * and changed only by admins or a catalog import, so each list is cached as a
 * whole and invalidated on every write here.
 */
@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  async list(kind: TaxonomyKind): Promise<TaxonomyEntry[]> {
    const cached = await this.cache.get<TaxonomyEntry[]>(listKey(kind));
    if (cached) return cached;
    const active = { restaurant: { deletedAt: null } };
    const rows =
      kind === 'category'
        ? await this.prisma.category.findMany({
            orderBy: { name: 'asc' },
            include: { _count: { select: { restaurants: { where: active } } } },
          })
        : await this.prisma.cuisine.findMany({
            orderBy: { name: 'asc' },
            include: { _count: { select: { restaurants: { where: active } } } },
          });
    const entries = rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      restaurantCount: row._count.restaurants,
    }));
    await this.cache.set(listKey(kind), entries, 60 * 60 * 1000);
    return entries;
  }

  async create(kind: TaxonomyKind, name: string): Promise<TaxonomyEntry> {
    const slug = slugify(name);
    const data = { name: name.trim(), slug };
    const exists =
      kind === 'category'
        ? await this.prisma.category.findUnique({ where: { slug } })
        : await this.prisma.cuisine.findUnique({ where: { slug } });
    if (exists)
      throw new ConflictException(`${kind} "${exists.name}" already exists`);
    const row =
      kind === 'category'
        ? await this.prisma.category.create({ data })
        : await this.prisma.cuisine.create({ data });
    await this.cache.del(listKey(kind));
    return { ...row, restaurantCount: 0 };
  }

  /** Removes the entry and its links (join rows cascade); restaurants stay. */
  async remove(kind: TaxonomyKind, slug: string): Promise<void> {
    const { count } =
      kind === 'category'
        ? await this.prisma.category.deleteMany({ where: { slug } })
        : await this.prisma.cuisine.deleteMany({ where: { slug } });
    if (count === 0) throw new NotFoundException(`No ${kind} "${slug}"`);
    await this.cache.del(listKey(kind));
  }

  invalidate(): Promise<boolean> {
    return this.cache.mdel(TAXONOMY_LIST_KEYS);
  }
}
