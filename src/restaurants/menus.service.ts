import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateMenuInput } from './restaurants.schemas.js';

export interface MenuView {
  id: string;
  name: string;
  description: string | null;
  items: {
    id: string;
    name: string;
    description: string | null;
    priceCents: number;
    currency: string;
    dietaryTags: string[];
    isAvailable: boolean;
  }[];
}

@Injectable()
export class MenusService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    restaurantId: string,
    includeUnavailable: boolean,
  ): Promise<MenuView[]> {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurantId, deletedAt: null },
      select: { id: true },
    });
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return this.prisma.menu.findMany({
      where: { restaurantId, isActive: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        items: {
          where: includeUnavailable ? {} : { isAvailable: true },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            description: true,
            priceCents: true,
            currency: true,
            dietaryTags: true,
            isAvailable: true,
          },
        },
      },
    });
  }

  /** A menu and all its items in one nested write (one transaction). */
  async create(
    restaurantId: string,
    input: CreateMenuInput,
  ): Promise<MenuView> {
    const { items, ...menu } = input;
    const created = await this.prisma.menu.create({
      data: { ...menu, restaurantId, items: { create: items } },
      select: { id: true },
    });
    const [view] = (await this.list(restaurantId, true)).filter(
      (m) => m.id === created.id,
    );
    return view;
  }

  async remove(restaurantId: string, menuId: string): Promise<void> {
    const { count } = await this.prisma.menu.deleteMany({
      where: { id: menuId, restaurantId },
    });
    if (count === 0) throw new NotFoundException('Menu not found');
  }
}
