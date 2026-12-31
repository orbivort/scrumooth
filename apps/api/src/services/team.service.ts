// Team Service
import prisma from '../utils/prisma.js';
import config from '../config/index.js';
import { NotFoundError, ForbiddenError, ConflictError, localizedError } from '../utils/errors.js';
import { GATE_CODES } from '@scrumooth/shared';
import { generateUUIDv7 } from '../utils/uuid.js';
import {
  withSerializableTransaction,
  type TransactionClient,
} from '../utils/serializableTransaction.js';
import { NotificationService } from './notification.service.js';
import {
  NotificationType,
  type Team,
  type TeamMember,
  type User,
  type UserRole,
} from '../generated/prisma/client.js';
import { logger } from '../utils/logger.js';

const notificationService = new NotificationService();

const ALLOWED_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'description'] as const;
type SortField = (typeof ALLOWED_SORT_FIELDS)[number];

// Team with members.
//
// The group columns are declared here rather than inherited from `Team` because only the team
// *detail* read resolves them (with the group's name and the current version of the shared
// Definition of Done); the list reads do not carry the group, and a raw `groupId` nobody can
// resolve would be a worse answer than none.
export type TeamWithMembers = Omit<Team, 'groupId' | 'groupJoinedAt' | 'groupDodVersionAtJoin'> & {
  members: (Omit<TeamMember, 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'> & {
    user: Omit<
      User,
      | 'password'
      | 'createdAt'
      | 'createdBy'
      | 'updatedAt'
      | 'updatedBy'
      | 'marketingOptIn'
      | 'marketingOptInAt'
      | 'termsAcceptedAt'
    >;
  })[];
  memberCount: number;
  maxSize: number;
  userRole?: UserRole;
  /**
   * The group this team shares a product with, when it belongs to one, naming the Definition of
   * Done that governs it: *"they must mutually define and comply with the same Definition of
   * Done."*
   */
  group?: TeamGroupSummary | null;
  /** The shared Definition of Done version the team adopted when it joined. */
  groupDodVersionAtJoin?: number | null;
  groupJoinedAt?: Date | null;
};

/** A team's group as the team surfaces it: who it is, and which shared DoD version is current. */
export interface TeamGroupSummary {
  id: string;
  name: string;
  /** The group's current Definition of Done version, to compare against the adopted one. */
  dodVersion: number;
}

// Create team data
export interface CreateTeamData {
  name: string;
  description?: string;
}

// Get teams params
export interface GetTeamsParams {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

// Add member data
export interface AddMemberData {
  email: string;
  role: UserRole;
}

class TeamService {
  /**
   * Get all teams for a user with pagination, search, and sorting
   */
  async getUserTeams(
    userId: string,
    params?: GetTeamsParams
  ): Promise<{
    teams: TeamWithMembers[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    const page = params?.page ?? 1;
    const limit = params?.limit ?? 10;
    const skip = (page - 1) * limit;
    const search = params?.search;
    const sortBy: SortField = ALLOWED_SORT_FIELDS.includes(params?.sortBy as SortField)
      ? (params?.sortBy as SortField)
      : 'createdAt';
    const sortOrder = params?.sortOrder ?? 'desc';

    const where = {
      members: {
        some: { userId },
      },
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' as const } },
          { description: { contains: search, mode: 'insensitive' as const } },
        ],
      }),
    };

    const [teams, total] = await Promise.all([
      prisma.team.findMany({
        where,
        select: {
          id: true,
          name: true,
          description: true,
          createdAt: true,
          createdBy: true,
          updatedAt: true,
          updatedBy: true,
          members: {
            select: {
              id: true,
              teamId: true,
              userId: true,
              role: true,
              joinedAt: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatarUrl: true,
                  locale: true,
                },
              },
            },
          },
          creator: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
        orderBy: { [sortBy]: sortOrder },
        skip,
        take: limit,
      }),
      prisma.team.count({ where }),
    ]);

    const teamsWithMemberCountAndRole = teams.map((team) => {
      const userMember = team.members.find((m) => m.userId === userId);
      return {
        ...team,
        memberCount: team.members.length,
        maxSize: config.team.maxSize,
        userRole: userMember?.role,
      };
    });

    return {
      teams: teamsWithMemberCountAndRole,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get team by ID
   */
  async getTeamById(teamId: string, userId: string): Promise<TeamWithMembers> {
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
        createdBy: true,
        updatedAt: true,
        updatedBy: true,
        members: {
          select: {
            id: true,
            teamId: true,
            userId: true,
            role: true,
            joinedAt: true,
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                avatarUrl: true,
                locale: true,
              },
            },
          },
        },
        // The team's group, resolved to the two facts the interface acts on: which group it is,
        // and which version of the shared Definition of Done is current -- so a team can see that
        // the version it adopted on joining is no longer the one in force.
        groupId: true,
        groupJoinedAt: true,
        groupDodVersionAtJoin: true,
        group: {
          select: {
            id: true,
            name: true,
            definitionOfDone: { select: { version: true } },
          },
        },
      },
    });

    if (!team) {
      throw new NotFoundError('Team');
    }

    const teamWithMemberCount: TeamWithMembers = {
      ...team,
      memberCount: team.members.length,
      maxSize: config.team.maxSize,
      group: team.group
        ? {
            id: team.group.id,
            name: team.group.name,
            dodVersion: team.group.definitionOfDone?.version ?? 0,
          }
        : null,
    };

    // Check if user is a member
    const isMember = team.members.some((m) => m.userId === userId);
    if (!isMember) {
      throw new ForbiddenError('You are not a member of this team');
    }

    return teamWithMemberCount;
  }

  /**
   * Create a new team
   */
  async createTeam(userId: string, data: CreateTeamData): Promise<TeamWithMembers> {
    const teamId = generateUUIDv7();
    const memberId = generateUUIDv7();

    const team = await prisma.team.create({
      data: {
        id: teamId,
        name: data.name,
        description: data.description,
        createdBy: userId,
        members: {
          create: {
            id: memberId,
            userId,
            role: 'PRODUCT_OWNER',
            createdBy: userId,
          },
        },
      },
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
        createdBy: true,
        updatedAt: true,
        updatedBy: true,
        members: {
          select: {
            id: true,
            teamId: true,
            userId: true,
            role: true,
            joinedAt: true,
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                avatarUrl: true,
                locale: true,
              },
            },
          },
        },
      },
    });

    // Create notification for the team creator
    const creator = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    if (creator) {
      try {
        await notificationService.createLocalized({
          userId,
          type: NotificationType.TEAM_CREATED,
          titleKey: 'teamCreated',
          titleParams: { teamName: team.name },
          messageKey: 'teamCreatedMessage',
          messageParams: { teamName: team.name },
          data: { teamId: team.id, teamName: team.name },
          createdBy: userId,
        });
      } catch (error) {
        logger.error('Failed to create team creation notification', { error });
      }
    }

    const teamWithMemberCount = {
      ...team,
      memberCount: team.members.length,
      maxSize: config.team.maxSize,
    };

    return teamWithMemberCount as TeamWithMembers;
  }

  /**
   * Update team
   */
  async updateTeam(
    teamId: string,
    userId: string,
    data: Partial<CreateTeamData>
  ): Promise<TeamWithMembers> {
    const team = await prisma.team.update({
      where: { id: teamId },
      data,
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
        createdBy: true,
        updatedAt: true,
        updatedBy: true,
        members: {
          select: {
            id: true,
            teamId: true,
            userId: true,
            role: true,
            joinedAt: true,
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                avatarUrl: true,
                locale: true,
              },
            },
          },
        },
      },
    });

    const updater = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, firstName: true, lastName: true, email: true },
    });

    if (updater && team.members.length > 0) {
      const membersToNotify = team.members.filter((member) => member.userId !== userId);

      if (membersToNotify.length > 0) {
        const notificationPromises = membersToNotify.map((member) =>
          notificationService.createLocalized({
            userId: member.userId,
            type: NotificationType.TEAM_UPDATED,
            titleKey: 'teamUpdated',
            titleParams: { teamName: team.name },
            messageKey: 'teamUpdatedMessage',
            messageParams: {
              teamName: team.name,
              updaterName: `${updater.firstName} ${updater.lastName}`,
            },
            data: { teamId: team.id, teamName: team.name },
            createdBy: userId,
          })
        );

        try {
          await Promise.all(notificationPromises);
        } catch (error) {
          logger.error('Failed to create team update notifications', { error });
        }
      }
    }

    const teamWithMemberCount = {
      ...team,
      memberCount: team.members.length,
      maxSize: config.team.maxSize,
    };

    return teamWithMemberCount;
  }

  /**
   * Delete team
   */
  async deleteTeam(teamId: string, userId: string): Promise<void> {
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: {
        productGoals: true,
        members: {
          include: {
            user: true,
          },
        },
      },
    });

    if (!team) {
      throw new NotFoundError('Team');
    }

    if (team.productGoals.length > 0) {
      throw new ConflictError(
        'Cannot delete team with existing product goals. Please delete all product goals associated with this team first.'
      );
    }

    const deleter = await prisma.user.findUnique({ where: { id: userId } });

    if (deleter && team.members.length > 0) {
      const membersToNotify = team.members.filter((member: TeamMember) => member.userId !== userId);

      if (membersToNotify.length > 0) {
        const notificationPromises = membersToNotify.map((member: TeamMember) =>
          notificationService.createLocalized({
            userId: member.userId,
            type: NotificationType.TEAM_DELETED,
            titleKey: 'teamDeleted',
            titleParams: { teamName: team.name },
            messageKey: 'teamDeletedMessage',
            messageParams: {
              teamName: team.name,
              deleterName: `${deleter.firstName} ${deleter.lastName}`,
            },
            data: { teamId: team.id, teamName: team.name },
            createdBy: userId,
          })
        );

        try {
          await Promise.all(notificationPromises);
        } catch (error) {
          logger.error('Failed to create team deletion notifications', { error });
        }
      }
    }

    await prisma.team.delete({
      where: { id: teamId },
    });
  }

  /**
   * Add member to team
   */
  async addMember(
    teamId: string,
    userId: string,
    data: AddMemberData
  ): Promise<TeamMember & { user: User }> {
    // Check if user is Product Owner or Scrum Master
    await this.checkTeamRole(teamId, userId, ['PRODUCT_OWNER', 'SCRUM_MASTER']);

    // Find user by email
    const userToAdd = await prisma.user.findUnique({
      where: { email: data.email.toLowerCase() },
    });

    if (!userToAdd) {
      throw new NotFoundError('User with this email');
    }

    // Check if already a member
    const existingMember = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId: userToAdd.id,
        },
      },
    });

    if (existingMember) {
      throw new ConflictError('User is already a team member');
    }

    const memberId = generateUUIDv7();

    // The two Guide rules this method holds -- one Product Owner and one Scrum Master, and no more
    // than `TEAM_MAX_SIZE` people -- are read-modify-write rules, so the count and the insert run in
    // one serializable transaction. Read outside it, two concurrent adds can each see zero holders
    // and both insert; at `Serializable` PostgreSQL aborts one of them, and the retry then sees the
    // row the winner wrote and refuses it with the same gate the caller would have seen anyway.
    const member = await withSerializableTransaction(async (tx) => {
      // Enforce exactly one Product Owner / Scrum Master per team
      if (data.role === 'PRODUCT_OWNER' || data.role === 'SCRUM_MASTER') {
        await this.assertLeadershipRoleAvailable(teamId, data.role, undefined, tx);
      }

      // Enforce the Scrum Guide maximum team size
      const memberCount = await tx.teamMember.count({ where: { teamId } });
      if (memberCount >= config.team.maxSize) {
        throw localizedError(
          'errors:teamSizeLimitReached',
          { max: config.team.maxSize },
          409,
          GATE_CODES.TEAM_SIZE_LIMIT
        );
      }

      return tx.teamMember.create({
        data: {
          id: memberId,
          teamId,
          userId: userToAdd.id,
          role: data.role,
          createdBy: userId,
        },
        include: {
          user: true,
          team: true,
        },
      });
    });

    // Create notification for the invited user
    const team = await prisma.team.findUnique({ where: { id: teamId } });
    const inviter = await prisma.user.findUnique({ where: { id: userId } });

    if (team && inviter) {
      await notificationService.createLocalized({
        userId: userToAdd.id,
        type: NotificationType.TEAM_INVITATION,
        titleKey: 'teamInvitation',
        titleParams: { teamName: team.name },
        messageKey: 'teamInvitationMessage',
        messageParams: {
          teamName: team.name,
          inviterName: `${inviter.firstName} ${inviter.lastName}`,
        },
        data: { teamId: team.id, teamName: team.name },
        createdBy: userId,
      });
    }

    return member;
  }

  /**
   * Remove member from team
   */
  async removeMember(teamId: string, userId: string, memberId: string): Promise<void> {
    await this.checkTeamRole(teamId, userId, ['PRODUCT_OWNER', 'SCRUM_MASTER']);

    const memberToRemove = await prisma.teamMember.findUnique({
      where: { id: memberId },
      include: { user: true },
    });

    if (!memberToRemove) {
      throw new NotFoundError('Team member');
    }

    if (memberToRemove.userId === userId) {
      throw new ForbiddenError(
        'You cannot remove yourself from the team. Ask another Product Owner or Scrum Master of this team to remove you.'
      );
    }

    const assignedTasks = await prisma.task.count({
      where: {
        assigneeId: memberToRemove.userId,
        sprint: { teamId },
      },
    });

    if (assignedTasks > 0) {
      throw new ConflictError(
        `Cannot remove team member. This user has ${assignedTasks} task${assignedTasks > 1 ? 's' : ''} assigned. Please reassign or complete these tasks before removing the member.`
      );
    }

    // Get team and remover info before deletion
    const team = await prisma.team.findUnique({ where: { id: teamId } });
    const remover = await prisma.user.findUnique({ where: { id: userId } });
    const removedUserId = memberToRemove.userId;

    await prisma.teamMember.delete({
      where: { id: memberId },
    });

    // Create notification for the removed user
    if (team && remover) {
      await notificationService.createLocalized({
        userId: removedUserId,
        type: NotificationType.TEAM_REMOVAL,
        titleKey: 'teamRemoval',
        titleParams: { teamName: team.name },
        messageKey: 'teamRemovalMessage',
        messageParams: {
          teamName: team.name,
          removerName: `${remover.firstName} ${remover.lastName}`,
        },
        data: { teamId: team.id, teamName: team.name },
        createdBy: userId,
      });
    }
  }

  /**
   * Update member role
   */
  async updateMemberRole(
    teamId: string,
    userId: string,
    memberId: string,
    role: UserRole
  ): Promise<TeamMember> {
    // Check if user is Scrum Master
    await this.checkTeamRole(teamId, userId, ['SCRUM_MASTER']);

    const member = await prisma.teamMember.findUnique({
      where: { id: memberId },
    });

    if (member?.teamId !== teamId) {
      throw new NotFoundError('Team member');
    }

    // Promoting a member to a leadership role is the same read-modify-write as adding one, so it
    // runs under the same serializable guarantee: two concurrent promotions cannot both see the
    // role as free and both take it.
    return withSerializableTransaction(async (tx) => {
      // Enforce exactly one Product Owner / Scrum Master per team
      if (role === 'PRODUCT_OWNER' || role === 'SCRUM_MASTER') {
        await this.assertLeadershipRoleAvailable(teamId, role, member.id, tx);
      }

      return tx.teamMember.update({
        where: { id: memberId },
        data: { role },
      });
    });
  }

  /**
   * Ensure the team does not already have a member with the given leadership role.
   * Each team can have exactly one Product Owner and one Scrum Master.
   *
   * The count is taken through the caller's transaction client, so it is part of the same
   * serializable read as the write it guards.
   */
  private async assertLeadershipRoleAvailable(
    teamId: string,
    role: 'PRODUCT_OWNER' | 'SCRUM_MASTER',
    excludeMemberId: string | undefined,
    client: TransactionClient
  ): Promise<void> {
    const count = await client.teamMember.count({
      where: {
        teamId,
        role,
        ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}),
      },
    });

    if (count > 0) {
      const roleLabel = role === 'PRODUCT_OWNER' ? 'Product Owner' : 'Scrum Master';
      throw localizedError(
        'errors:roleAlreadyTaken',
        { role: roleLabel },
        409,
        GATE_CODES.LEADERSHIP_ROLE_TAKEN
      );
    }
  }

  /**
   * Check if user has required role in team
   */
  private async checkTeamRole(
    teamId: string,
    userId: string,
    roles: UserRole[]
  ): Promise<TeamMember> {
    const member = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId,
        },
      },
    });

    if (!member || !roles.includes(member.role)) {
      throw new ForbiddenError('Insufficient permissions');
    }

    return member;
  }

  /**
   * Check if user has required global role
   */
  /**
   * Get user's role in a specific team
   */
  async getUserRoleInTeam(userId: string, teamId: string): Promise<UserRole | null> {
    const member = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId,
        },
      },
    });

    return member?.role ?? null;
  }

  /**
   * Validate user is a member of team
   */
  async validateTeamMembership(userId: string, teamId: string): Promise<boolean> {
    const member = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId,
        },
      },
    });

    return !!member;
  }

  /**
   * Get user's teams with their roles
   */
  async getUserTeamsWithRoles(userId: string): Promise<
    (Team & {
      userRole: UserRole;
      memberCount: number;
      maxSize: number;
      members: (TeamMember & { user: User })[];
    })[]
  > {
    const teams = await prisma.team.findMany({
      where: {
        members: {
          some: { userId },
        },
      },
      include: {
        members: {
          include: {
            user: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return teams
      .filter((team) => team.members.length > 0)
      .map((team) => {
        const userMember = team.members.find((m) => m.userId === userId);
        if (!userMember) {
          throw new NotFoundError('User is not a member of the team');
        }
        return {
          ...team,
          userRole: userMember.role,
          memberCount: team.members.length,
          maxSize: config.team.maxSize,
        };
      });
  }
}

export const teamService = new TeamService();
export default teamService;
