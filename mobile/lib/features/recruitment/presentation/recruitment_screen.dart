import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';

enum _RecruitmentTab { pipeline, referrals, jobs }

const _pipelineStages = <String>[
  'Applied',
  'Screening',
  'Interview',
  'Selected',
  'Hired',
  'Rejected',
];

class RecruitmentScreen extends ConsumerStatefulWidget {
  const RecruitmentScreen({super.key});

  @override
  ConsumerState<RecruitmentScreen> createState() => _RecruitmentScreenState();
}

class _RecruitmentScreenState extends ConsumerState<RecruitmentScreen> {
  _RecruitmentTab? _selectedTab;
  String _stageFilter = 'All';
  String _searchQuery = '';
  bool _busy = false;

  late Future<
      ({
        List<Map<String, dynamic>> jobs,
        List<Map<String, dynamic>> candidates,
        List<Map<String, dynamic>> departments,
      })> _future;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<
      ({
        List<Map<String, dynamic>> jobs,
        List<Map<String, dynamic>> candidates,
        List<Map<String, dynamic>> departments,
      })> _load() =>
      ref.read(hrmsRepositoryProvider).recruitmentBundle();

  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  static bool _isHrOrCeo(AppUser user) => user.isCeo || user.isHr;

  static String _normalizePerson(String? value) => (value ?? '')
      .replaceAll(RegExp(r'\s*\([^)]*\)'), '')
      .trim()
      .toLowerCase();

  static bool _isOwnReferral(Map<String, dynamic> c, AppUser user) {
    final myCode = user.employeeId.trim().toLowerCase();
    final myName = _normalizePerson(user.name);
    final refCode =
        (c['referrerEmployeeId'] ?? c['referrer_employee_id'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
    final refName = _normalizePerson(
      (c['referrerName'] ?? c['referrer_name'] ?? '').toString(),
    );
    return (myCode.isNotEmpty && refCode == myCode) ||
        (myName.isNotEmpty && refName == myName);
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const BusinzLoadingSkeleton(itemCount: 4, height: 96);
    }

    final isHrOrCeo = _isHrOrCeo(user);
    final availableTabs = isHrOrCeo
        ? const [
            _RecruitmentTab.pipeline,
            _RecruitmentTab.referrals,
            _RecruitmentTab.jobs,
          ]
        : const [
            _RecruitmentTab.referrals,
            _RecruitmentTab.jobs,
          ];

    final activeTab = (_selectedTab != null &&
            availableTabs.contains(_selectedTab))
        ? _selectedTab!
        : (isHrOrCeo ? _RecruitmentTab.pipeline : _RecruitmentTab.referrals);

    return FutureBuilder<
        ({
          List<Map<String, dynamic>> jobs,
          List<Map<String, dynamic>> candidates,
          List<Map<String, dynamic>> departments,
        })>(
      future: _future,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done &&
            !snapshot.hasData) {
          return const BusinzLoadingSkeleton(itemCount: 5, height: 100);
        }
        if (snapshot.hasError && !snapshot.hasData) {
          return AppErrorView(error: snapshot.error!, onRetry: _reload);
        }

        final bundle = snapshot.data ??
            (
              jobs: const <Map<String, dynamic>>[],
              candidates: const <Map<String, dynamic>>[],
              departments: const <Map<String, dynamic>>[],
            );
        final allJobs = bundle.jobs;
        final visibleCandidates = isHrOrCeo
            ? bundle.candidates
            : bundle.candidates
                .where((c) => _isOwnReferral(c, user))
                .toList(growable: false);

        final referralCandidates = visibleCandidates
            .where((c) => (c['referrerName'] ?? '').toString().trim().isNotEmpty)
            .toList(growable: false);

        final pendingCount = referralCandidates
            .where((c) =>
                (c['referralStatus'] ?? 'Pending').toString() == 'Pending')
            .length;
        final acceptedCount = referralCandidates
            .where((c) => (c['referralStatus'] ?? '').toString() == 'Accepted')
            .length;
        final hiredCount = referralCandidates
            .where((c) => (c['stage'] ?? '').toString() == 'Hired')
            .length;

        return Stack(
          children: [
            RefreshIndicator(
              onRefresh: () async {
                _reload();
                await _future;
              },
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 108),
                children: [
                  // Action Bar Header
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          isHrOrCeo
                              ? 'Recruitment & Referral Portal'
                              : 'Employee Referral Portal',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context)
                              .textTheme
                              .titleMedium
                              ?.copyWith(fontWeight: FontWeight.w800),
                        ),
                      ),
                      const SizedBox(width: 8),
                      if (isHrOrCeo)
                        _GlossActionPill(
                          icon: Icons.work_outline_rounded,
                          label: 'Post Job',
                          outlined: true,
                          onTap: () => _openPostJobSheet(bundle.departments),
                        ),
                      if (isHrOrCeo) const SizedBox(width: 8),
                      _GlossActionPill(
                        icon: Icons.person_add_alt_1_rounded,
                        label: 'Refer',
                        onTap: () => _openReferSheet(user, allJobs),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),

                  // Role-Adaptive Segmented Tabs
                  AdaptiveSegmentedControl<_RecruitmentTab>(
                    values: availableTabs,
                    selected: activeTab,
                    labelBuilder: (tab) => switch (tab) {
                      _RecruitmentTab.pipeline =>
                        'Pipeline (${visibleCandidates.length})',
                      _RecruitmentTab.referrals => isHrOrCeo
                          ? 'Referrals${pendingCount > 0 ? ' · $pendingCount' : ''}'
                          : 'My Referrals (${referralCandidates.length})',
                      _RecruitmentTab.jobs =>
                        isHrOrCeo ? 'Jobs (${allJobs.length})' : 'Open Jobs (${allJobs.length})',
                    },
                    onChanged: (tab) => setState(() => _selectedTab = tab),
                  ),
                  const SizedBox(height: 14),

                  // Instant Search Bar
                  BusinzSearchBar(
                    hintText: switch (activeTab) {
                      _RecruitmentTab.pipeline =>
                        'Search candidates, roles, or referrers…',
                      _RecruitmentTab.referrals =>
                        'Search referred candidates or roles…',
                      _RecruitmentTab.jobs =>
                        'Search job titles, departments, or locations…',
                    },
                    onChanged: (value) =>
                        setState(() => _searchQuery = value.trim().toLowerCase()),
                  ),
                  const SizedBox(height: 14),

                  if (activeTab == _RecruitmentTab.pipeline)
                    ..._buildPipelineTab(
                      context: context,
                      user: user,
                      candidates: visibleCandidates,
                      isHrOrCeo: isHrOrCeo,
                    )
                  else if (activeTab == _RecruitmentTab.referrals)
                    ..._buildReferralsTab(
                      context: context,
                      user: user,
                      referrals: referralCandidates,
                      jobs: allJobs,
                      isHrOrCeo: isHrOrCeo,
                      pendingCount: pendingCount,
                      acceptedCount: acceptedCount,
                      hiredCount: hiredCount,
                    )
                  else
                    ..._buildJobsTab(
                      context: context,
                      user: user,
                      jobs: allJobs,
                      departments: bundle.departments,
                      isHrOrCeo: isHrOrCeo,
                    ),
                ],
              ),
            ),
            if (_busy)
              Positioned.fill(
                child: ColoredBox(
                  color: Colors.black.withValues(alpha: 0.16),
                  child: const Center(child: CircularProgressIndicator()),
                ),
              ),
          ],
        );
      },
    );
  }

  List<Widget> _buildPipelineTab({
    required BuildContext context,
    required AppUser user,
    required List<Map<String, dynamic>> candidates,
    required bool isHrOrCeo,
  }) {
    final stages = ['All', ..._pipelineStages];
    final filtered = candidates.where((c) {
      final stg = (c['stage'] ?? 'Applied').toString();
      if (_stageFilter != 'All' && stg != _stageFilter) return false;
      if (_searchQuery.isEmpty) return true;
      final hay = [
        c['name'],
        c['jobTitle'],
        c['email'],
        c['phone'],
        c['referrerName'],
        stg,
      ].join(' ').toLowerCase();
      return hay.contains(_searchQuery);
    }).toList(growable: false);

    return [
      SizedBox(
        height: 40,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: stages.length,
          separatorBuilder: (_, __) => const SizedBox(width: 8),
          itemBuilder: (context, idx) {
            final stg = stages[idx];
            final count = stg == 'All'
                ? candidates.length
                : candidates
                    .where((c) => (c['stage'] ?? 'Applied').toString() == stg)
                    .length;
            final selected = _stageFilter == stg;
            return ChoiceChip(
              label: Text('$stg ($count)'),
              selected: selected,
              onSelected: (_) => setState(() => _stageFilter = stg),
            );
          },
        ),
      ),
      const SizedBox(height: 14),
      if (filtered.isEmpty)
        const EmptyState(
          icon: Icons.people_outline_rounded,
          title: 'No candidates in this stage',
          message:
              'Candidates from employee referrals and job applications appear here.',
        )
      else
        for (final cand in filtered) ...[
          _CandidatePipelineCard(
            candidate: cand,
            canManage: isHrOrCeo,
            onChangeStage: (stage) => _handleStageChange(user, cand, stage),
            onReviewTap: () => _openReviewSheet(user, cand),
          ),
          const SizedBox(height: 12),
        ],
    ];
  }

  List<Widget> _buildReferralsTab({
    required BuildContext context,
    required AppUser user,
    required List<Map<String, dynamic>> referrals,
    required List<Map<String, dynamic>> jobs,
    required bool isHrOrCeo,
    required int pendingCount,
    required int acceptedCount,
    required int hiredCount,
  }) {
    final filtered = referrals.where((c) {
      if (_searchQuery.isEmpty) return true;
      final hay = [
        c['name'],
        c['jobTitle'],
        c['email'],
        c['phone'],
        c['referrerName'],
        c['referralStatus'],
        c['stage'],
      ].join(' ').toLowerCase();
      return hay.contains(_searchQuery);
    }).toList(growable: false);

    return [
      // 2x2 Apple Glossy Referral KPI Summary Grid
      BusinzBentoGrid(
        minTileHeight: 84,
        children: [
          BusinzKpiCard(
            label: isHrOrCeo ? 'Total Referrals' : 'My Referrals',
            value: '${referrals.length}',
            icon: Icons.groups_2_outlined,
            pastelColor: AppTokens.pastelBlue,
            accentColor: AppTokens.brandPrimary,
          ),
          BusinzKpiCard(
            label: 'Pending Review',
            value: '$pendingCount',
            icon: Icons.hourglass_top_rounded,
            pastelColor: AppTokens.pastelAmber,
            accentColor: AppTokens.warning,
          ),
          BusinzKpiCard(
            label: 'Accepted',
            value: '$acceptedCount',
            icon: Icons.verified_outlined,
            pastelColor: AppTokens.pastelMint,
            accentColor: AppTokens.success,
          ),
          BusinzKpiCard(
            label: 'Hired',
            value: '$hiredCount',
            icon: Icons.workspace_premium_outlined,
            pastelColor: AppTokens.pastelLavender,
            accentColor: AppTokens.brandDeep,
          ),
        ],
      ),
      const SizedBox(height: 16),
      AppSectionHeader(
        title: isHrOrCeo ? 'Referred Candidates' : 'My Referred Candidates',
        count: filtered.length,
        actionLabel: '+ Refer',
        onAction: () => _openReferSheet(user, jobs),
      ),
      const SizedBox(height: 10),
      if (filtered.isEmpty)
        BusinzGlossCard(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              BusinzGlossIconBadge(
                icon: Icons.person_add_alt_1_rounded,
                iconColor: AppTokens.brandPrimary,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelMint),
                size: 52,
                iconSize: 26,
                radius: 16,
              ),
              const SizedBox(height: 12),
              Text(
                'No Candidate Referrals Yet',
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 6),
              Text(
                'Recommend great talent for open roles and track HR/CEO review status live.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 16),
              BusinzPrimaryButton(
                label: 'Refer First Candidate',
                icon: Icons.person_add_alt_1_rounded,
                onPressed: () => _openReferSheet(user, jobs),
              ),
            ],
          ),
        )
      else
        for (final cand in filtered) ...[
          _ReferralCandidateCard(
            candidate: cand,
            canReview: isHrOrCeo,
            onAccept: () => _openReviewSheet(user, cand, initialAction: 'accept'),
            onReject: () => _openReviewSheet(user, cand, initialAction: 'reject'),
            onHire: () => _openReviewSheet(user, cand, initialAction: 'hire'),
          ),
          const SizedBox(height: 12),
        ],
    ];
  }

  List<Widget> _buildJobsTab({
    required BuildContext context,
    required AppUser user,
    required List<Map<String, dynamic>> jobs,
    required List<Map<String, dynamic>> departments,
    required bool isHrOrCeo,
  }) {
    final filtered = jobs.where((j) {
      if (!isHrOrCeo &&
          (j['status'] ?? 'Active').toString().toLowerCase() == 'closed') {
        return false;
      }
      if (_searchQuery.isEmpty) return true;
      final hay = [
        j['title'],
        j['department'],
        j['location'],
        j['type'],
        j['salaryRange'],
        j['description'],
      ].join(' ').toLowerCase();
      return hay.contains(_searchQuery);
    }).toList(growable: false);

    return [
      AppSectionHeader(
        title: isHrOrCeo ? 'Company Job Openings' : 'Open Positions',
        count: filtered.length,
        actionLabel: isHrOrCeo ? '+ New Job' : null,
        onAction: isHrOrCeo ? () => _openPostJobSheet(departments) : null,
      ),
      const SizedBox(height: 10),
      if (filtered.isEmpty)
        BusinzGlossCard(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              BusinzGlossIconBadge(
                icon: Icons.work_outline_rounded,
                iconColor: AppTokens.brandPrimary,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                size: 52,
                iconSize: 26,
                radius: 16,
              ),
              const SizedBox(height: 12),
              Text(
                'No Job Openings Published',
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 6),
              Text(
                isHrOrCeo
                    ? 'Publish a job opening to receive employee referrals and applications.'
                    : 'No open roles are listed right now. You can still submit a general referral.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 16),
              BusinzPrimaryButton(
                label: isHrOrCeo ? 'Create Job Opening' : 'Refer Candidate',
                icon: isHrOrCeo
                    ? Icons.add_rounded
                    : Icons.person_add_alt_1_rounded,
                onPressed: () => isHrOrCeo
                    ? _openPostJobSheet(departments)
                    : _openReferSheet(user, jobs),
              ),
            ],
          ),
        )
      else
        for (final job in filtered) ...[
          _JobOpeningCard(
            job: job,
            canManage: isHrOrCeo,
            onReferTap: () =>
                _openReferSheet(user, jobs, preselectedJobId: job['id'].toString()),
            onToggleStatus: () => _toggleJobStatus(job),
            onDelete: () => _deleteJob(job),
          ),
          const SizedBox(height: 12),
        ],
    ];
  }

  Future<void> _handleStageChange(
    AppUser user,
    Map<String, dynamic> candidate,
    String newStage,
  ) async {
    if (newStage == 'Hired') {
      await _openReviewSheet(user, candidate, initialAction: 'hire');
      return;
    }
    setState(() => _busy = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .updateCandidateStage(candidate['id'].toString(), newStage);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              '${candidate['name']} moved to $newStage.',
            ),
          ),
        );
      }
      _reload();
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Failed to update stage: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggleJobStatus(Map<String, dynamic> job) async {
    final current = (job['status'] ?? 'Active').toString();
    final next = current.toLowerCase() == 'active' ? 'Closed' : 'Active';
    setState(() => _busy = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .updateJobOpeningStatus(job['id'].toString(), next);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Job marked as $next.')),
        );
      }
      _reload();
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to update job: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _deleteJob(Map<String, dynamic> job) async {
    final ok = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Delete job opening?',
      message: 'Remove "${job['title']}" from active job openings?',
      confirmLabel: 'Delete',
      destructive: true,
    );
    if (!ok) return;
    setState(() => _busy = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .deleteJobOpening(job['id'].toString());
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Job opening removed.')),
        );
      }
      _reload();
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to delete job: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openPostJobSheet(
    List<Map<String, dynamic>> departments,
  ) async {
    final titleCtrl = TextEditingController();
    final locationCtrl = TextEditingController(text: 'Chennai, TN');
    final salaryCtrl = TextEditingController(text: '₹6L - ₹10L');
    final positionsCtrl = TextEditingController(text: '1');
    final descCtrl = TextEditingController();
    String selectedType = 'Full-Time';
    String selectedDeptId =
        departments.isNotEmpty ? (departments.first['id'] ?? '').toString() : '';
    String selectedDeptName = departments.isNotEmpty
        ? (departments.first['name'] ?? 'Engineering').toString()
        : 'Engineering';
    bool saving = false;
    String? error;

    await showBusinzBottomSheet<void>(
      context: context,
      builder: (sheetCtx) => _ControllerScope(
        controllers: [
          titleCtrl,
          locationCtrl,
          salaryCtrl,
          positionsCtrl,
          descCtrl,
        ],
        child: StatefulBuilder(
        builder: (sheetCtx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            6,
            20,
            MediaQuery.viewInsetsOf(sheetCtx).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Post Job Opening',
                  style: Theme.of(sheetCtx)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(
                  'Published openings sync immediately with Web & Mobile Referral Portals.',
                  style: Theme.of(sheetCtx).textTheme.bodySmall,
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: titleCtrl,
                  textCapitalization: TextCapitalization.words,
                  decoration: const InputDecoration(
                    labelText: 'Job Title *',
                    hintText: 'e.g. Senior Flutter Developer',
                    prefixIcon: Icon(Icons.work_outline_rounded),
                  ),
                ),
                const SizedBox(height: 12),
                if (departments.isNotEmpty)
                  DropdownButtonFormField<String>(
                    isExpanded: true,
                    initialValue: selectedDeptId.isNotEmpty ? selectedDeptId : null,
                    decoration: const InputDecoration(
                      labelText: 'Department',
                      prefixIcon: Icon(Icons.apartment_rounded),
                    ),
                    items: departments
                        .map(
                          (d) => DropdownMenuItem<String>(
                            value: (d['id'] ?? '').toString(),
                            child: Text(
                              (d['name'] ?? 'Department').toString(),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        )
                        .toList(),
                    onChanged: (val) {
                      if (val == null) return;
                      final match = departments.firstWhere(
                        (d) => d['id'].toString() == val,
                        orElse: () => const {},
                      );
                      setSheet(() {
                        selectedDeptId = val;
                        selectedDeptName =
                            (match['name'] ?? selectedDeptName).toString();
                      });
                    },
                  ),
                if (departments.isNotEmpty) const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        isExpanded: true,
                        initialValue: selectedType,
                        decoration: const InputDecoration(
                          labelText: 'Job Type',
                        ),
                        items: const [
                          DropdownMenuItem(
                              value: 'Full-Time', child: Text('Full-Time')),
                          DropdownMenuItem(
                              value: 'Part-Time', child: Text('Part-Time')),
                          DropdownMenuItem(
                              value: 'Contract', child: Text('Contract')),
                          DropdownMenuItem(
                              value: 'Internship', child: Text('Internship')),
                        ],
                        onChanged: (v) {
                          if (v != null) setSheet(() => selectedType = v);
                        },
                      ),
                    ),
                    const SizedBox(width: 10),
                    SizedBox(
                      width: 112,
                      child: TextField(
                        controller: positionsCtrl,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: 'Openings',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: locationCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Location',
                          prefixIcon: Icon(Icons.location_on_outlined),
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: salaryCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Salary Range',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: descCtrl,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'Role Description',
                    hintText: 'Key responsibilities, skills & shift expectations…',
                  ),
                ),
                if (error != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    error!,
                    style: TextStyle(
                      color: Theme.of(sheetCtx).colorScheme.error,
                      fontWeight: FontWeight.w600,
                      fontSize: 13,
                    ),
                  ),
                ],
                const SizedBox(height: 18),
                BusinzPrimaryButton(
                  label: 'Publish Job Opening',
                  icon: Icons.publish_rounded,
                  loading: saving,
                  onPressed: saving
                      ? null
                      : () async {
                          if (titleCtrl.text.trim().isEmpty) {
                            setSheet(() => error = 'Job title is required.');
                            return;
                          }
                          setSheet(() {
                            saving = true;
                            error = null;
                          });
                          try {
                            await ref
                                .read(hrmsRepositoryProvider)
                                .createJobOpening(
                                  title: titleCtrl.text.trim(),
                                  departmentId: selectedDeptId,
                                  departmentName: selectedDeptName,
                                  location: locationCtrl.text.trim(),
                                  type: selectedType,
                                  positions:
                                      int.tryParse(positionsCtrl.text.trim()) ??
                                          1,
                                  salaryRange: salaryCtrl.text.trim(),
                                  description: descCtrl.text.trim(),
                                );
                            if (!sheetCtx.mounted) return;
                            Navigator.pop(sheetCtx);
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content:
                                      Text('Job opening published successfully.'),
                                ),
                              );
                            }
                            _reload();
                          } catch (err) {
                            if (sheetCtx.mounted) {
                              setSheet(() => error = err.toString());
                            }
                          } finally {
                            if (sheetCtx.mounted) {
                              setSheet(() => saving = false);
                            }
                          }
                        },
                ),
              ],
            ),
          ),
        ),
      ),
      ),
    );
  }

  Future<void> _openReferSheet(
    AppUser user,
    List<Map<String, dynamic>> jobs, {
    String? preselectedJobId,
  }) async {
    final activeJobs = jobs
        .where(
            (j) => (j['status'] ?? 'Active').toString().toLowerCase() != 'closed')
        .toList();
    final pickerJobs = activeJobs.isNotEmpty ? activeJobs : jobs;

    final nameCtrl = TextEditingController();
    final emailCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    final notesCtrl = TextEditingController();
    String selectedJobId = preselectedJobId ??
        (pickerJobs.isNotEmpty ? pickerJobs.first['id'].toString() : 'JOB-GENERAL');
    String customRoleTitle = '';
    bool submitting = false;
    String? error;

    await showBusinzBottomSheet<void>(
      context: context,
      builder: (sheetCtx) => _ControllerScope(
        controllers: [nameCtrl, emailCtrl, phoneCtrl, notesCtrl],
        child: StatefulBuilder(
        builder: (sheetCtx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            6,
            20,
            MediaQuery.viewInsetsOf(sheetCtx).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Refer Candidate',
                  style: Theme.of(sheetCtx)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(
                  'Submitted by: ${user.name}${user.employeeId.isNotEmpty ? ' (${user.employeeId})' : ''}',
                  style: TextStyle(
                    color: Theme.of(sheetCtx).colorScheme.primary,
                    fontWeight: FontWeight.w700,
                    fontSize: 12.5,
                  ),
                ),
                const SizedBox(height: 16),
                if (pickerJobs.isNotEmpty)
                  DropdownButtonFormField<String>(
                    isExpanded: true,
                    initialValue: pickerJobs.any(
                            (j) => j['id'].toString() == selectedJobId)
                        ? selectedJobId
                        : pickerJobs.first['id'].toString(),
                    decoration: const InputDecoration(
                      labelText: 'Target Job Opening *',
                      prefixIcon: Icon(Icons.work_outline_rounded),
                    ),
                    items: pickerJobs
                        .map(
                          (j) => DropdownMenuItem<String>(
                            value: j['id'].toString(),
                            child: Text(
                              '${j['title']} (${j['department']})',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        )
                        .toList(),
                    onChanged: (val) {
                      if (val != null) setSheet(() => selectedJobId = val);
                    },
                  )
                else
                  TextField(
                    onChanged: (v) => customRoleTitle = v,
                    decoration: const InputDecoration(
                      labelText: 'Target Role *',
                      hintText: 'e.g. Production Executive',
                      prefixIcon: Icon(Icons.work_outline_rounded),
                    ),
                  ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameCtrl,
                  textCapitalization: TextCapitalization.words,
                  decoration: const InputDecoration(
                    labelText: 'Candidate Full Name *',
                    prefixIcon: Icon(Icons.person_outline_rounded),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: emailCtrl,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Candidate Email *',
                    prefixIcon: Icon(Icons.alternate_email_rounded),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: phoneCtrl,
                  keyboardType: TextInputType.phone,
                  maxLength: 10,
                  decoration: const InputDecoration(
                    labelText: '10-Digit Mobile Number',
                    counterText: '',
                    prefixIcon: Icon(Icons.phone_outlined),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: notesCtrl,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'Why do you recommend this candidate?',
                    hintText: 'Relevant experience, skills, notice period…',
                  ),
                ),
                if (error != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    error!,
                    style: TextStyle(
                      color: Theme.of(sheetCtx).colorScheme.error,
                      fontWeight: FontWeight.w600,
                      fontSize: 13,
                    ),
                  ),
                ],
                const SizedBox(height: 18),
                BusinzPrimaryButton(
                  label: 'Submit Referral',
                  icon: Icons.send_rounded,
                  loading: submitting,
                  onPressed: submitting
                      ? null
                      : () async {
                          final cleanName = nameCtrl.text.trim();
                          final cleanEmail = emailCtrl.text.trim();
                          final cleanPhone =
                              phoneCtrl.text.replaceAll(RegExp(r'\D'), '');

                          if (cleanName.isEmpty) {
                            setSheet(
                                () => error = 'Candidate full name is required.');
                            return;
                          }
                          if (!RegExp(r"^[A-Za-z][A-Za-z\s.'-]*$")
                              .hasMatch(cleanName)) {
                            setSheet(() =>
                                error = 'Candidate name must contain letters only.');
                            return;
                          }
                          if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$')
                              .hasMatch(cleanEmail)) {
                            setSheet(() =>
                                error = 'Enter a valid candidate email address.');
                            return;
                          }
                          if (cleanPhone.isNotEmpty && cleanPhone.length != 10) {
                            setSheet(() =>
                                error = 'Phone number must be exactly 10 digits.');
                            return;
                          }

                          final matchedJob = pickerJobs.firstWhere(
                            (j) => j['id'].toString() == selectedJobId,
                            orElse: () => const {},
                          );
                          final jobTitle = (matchedJob['title'] ??
                                  (customRoleTitle.trim().isNotEmpty
                                      ? customRoleTitle.trim()
                                      : 'Open Role'))
                              .toString();

                          setSheet(() {
                            submitting = true;
                            error = null;
                          });
                          try {
                            await ref
                                .read(hrmsRepositoryProvider)
                                .referCandidate(
                                  name: cleanName,
                                  email: cleanEmail,
                                  phone: cleanPhone,
                                  jobId: selectedJobId,
                                  jobTitle: jobTitle,
                                  referrerEmployeeId: user.employeeId,
                                  referrerName: '${user.name} (${user.displayRoleLabel})',
                                  notes: notesCtrl.text.trim(),
                                );
                            if (!sheetCtx.mounted) return;
                            Navigator.pop(sheetCtx);
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    'Referral submitted for $cleanName. Sent to HR & CEO for review.',
                                  ),
                                ),
                              );
                            }
                            _reload();
                          } catch (err) {
                            if (sheetCtx.mounted) {
                              setSheet(() => error = err.toString());
                            }
                          } finally {
                            if (sheetCtx.mounted) {
                              setSheet(() => submitting = false);
                            }
                          }
                        },
                ),
              ],
            ),
          ),
        ),
      ),
      ),
    );
  }

  Future<void> _openReviewSheet(
    AppUser user,
    Map<String, dynamic> candidate, {
    String initialAction = 'accept',
  }) async {
    String action = initialAction;
    final notesCtrl = TextEditingController();
    bool saving = false;

    await showBusinzBottomSheet<void>(
      context: context,
      builder: (sheetCtx) => _ControllerScope(
        controllers: [notesCtrl],
        child: StatefulBuilder(
        builder: (sheetCtx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            6,
            20,
            MediaQuery.viewInsetsOf(sheetCtx).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Executive Referral Review',
                  style: Theme.of(sheetCtx)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 12),
                BusinzGlossCard(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    children: [
                      DetailKeyValueRow(
                        label: 'Candidate',
                        value: (candidate['name'] ?? '').toString(),
                      ),
                      DetailKeyValueRow(
                        label: 'Target Role',
                        value: (candidate['jobTitle'] ?? 'Open Role').toString(),
                      ),
                      DetailKeyValueRow(
                        label: 'Email',
                        value: (candidate['email'] ?? '').toString(),
                        singleLineValue: true,
                      ),
                      if ((candidate['phone'] ?? '').toString().isNotEmpty)
                        DetailKeyValueRow(
                          label: 'Phone',
                          value: candidate['phone'].toString(),
                        ),
                      if ((candidate['referrerName'] ?? '')
                          .toString()
                          .isNotEmpty)
                        DetailKeyValueRow(
                          label: 'Referred By',
                          value: candidate['referrerName'].toString(),
                        ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),
                AdaptiveSegmentedControl<String>(
                  values: const ['accept', 'hire', 'reject'],
                  selected: action,
                  labelBuilder: (v) => switch (v) {
                    'accept' => 'Accept',
                    'hire' => 'Hire Now',
                    _ => 'Reject',
                  },
                  onChanged: (v) => setSheet(() => action = v),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: notesCtrl,
                  maxLines: 3,
                  decoration: InputDecoration(
                    labelText: 'Review Notes (Optional)',
                    hintText: switch (action) {
                      'accept' =>
                        'e.g. Shortlisted for technical interview round.',
                      'hire' => 'e.g. Approved for immediate onboarding.',
                      _ => 'e.g. Position filled or skill mismatch.',
                    },
                  ),
                ),
                const SizedBox(height: 18),
                BusinzPrimaryButton(
                  label: switch (action) {
                    'accept' => 'Accept Referral & Move to Interview',
                    'hire' => 'Confirm Hire & Onboard',
                    _ => 'Confirm Rejection',
                  },
                  icon: switch (action) {
                    'accept' => Icons.check_circle_outline_rounded,
                    'hire' => Icons.workspace_premium_rounded,
                    _ => Icons.cancel_outlined,
                  },
                  loading: saving,
                  onPressed: saving
                      ? null
                      : () async {
                          setSheet(() => saving = true);
                          final roleLabel = user.isCeo ? 'CEO' : 'HR';
                          final signature = '${user.name} ($roleLabel)';
                          try {
                            final repo = ref.read(hrmsRepositoryProvider);
                            if (action == 'hire') {
                              final onboarded =
                                  await repo.hireCandidateAsEmployee(
                                candidate: candidate,
                                reviewerName: signature,
                                notes: notesCtrl.text.trim(),
                              );
                              if (sheetCtx.mounted) Navigator.pop(sheetCtx);
                              if (mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(
                                    content: Text(
                                      onboarded
                                          ? '${candidate['name']} hired and added to Employee Directory.'
                                          : '${candidate['name']} marked as Hired.',
                                    ),
                                  ),
                                );
                              }
                            } else {
                              await repo.reviewReferral(
                                candidateId: candidate['id'].toString(),
                                status: action == 'accept'
                                    ? 'Accepted'
                                    : 'Rejected',
                                reviewerName: signature,
                                notes: notesCtrl.text.trim(),
                                newStage: action == 'accept'
                                    ? 'Interview'
                                    : 'Rejected',
                              );
                              if (sheetCtx.mounted) Navigator.pop(sheetCtx);
                              if (mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(
                                    content: Text(
                                      action == 'accept'
                                          ? 'Referral accepted for interview.'
                                          : 'Referral rejected.',
                                    ),
                                  ),
                                );
                              }
                            }
                            _reload();
                          } catch (err) {
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text('Action failed: $err'),
                                  backgroundColor:
                                      Theme.of(context).colorScheme.error,
                                ),
                              );
                            }
                          } finally {
                            if (sheetCtx.mounted) {
                              setSheet(() => saving = false);
                            }
                          }
                        },
                ),
              ],
            ),
          ),
        ),
      ),
      ),
    );
  }
}

class _ControllerScope extends StatefulWidget {
  const _ControllerScope({
    required this.controllers,
    required this.child,
  });

  final List<ChangeNotifier> controllers;
  final Widget child;

  @override
  State<_ControllerScope> createState() => _ControllerScopeState();
}

class _ControllerScopeState extends State<_ControllerScope> {
  @override
  void dispose() {
    for (final c in widget.controllers) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

class _GlossActionPill extends StatelessWidget {
  const _GlossActionPill({
    required this.icon,
    required this.label,
    required this.onTap,
    this.outlined = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool outlined;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    if (outlined) {
      return BusinzGlossCard(
        borderRadius: 999,
        onTap: onTap,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 15, color: scheme.primary),
            const SizedBox(width: 5),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w800,
                color: isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary,
              ),
            ),
          ],
        ),
      );
    }

    return Container(
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: AppTokens.glossyBrandGradient,
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
        ),
        borderRadius: BorderRadius.circular(999),
        boxShadow: AppTokens.glossyButtonShadow(AppTokens.brandPrimary),
      ),
      child: CustomPaint(
        foregroundPainter: const AppleSpecularRimPainter(
          borderRadius: 999,
          isDark: false,
          isColoredSurface: true,
          glossStrength: 1.0,
        ),
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(999),
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(999),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 8),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(icon, size: 15, color: Colors.white),
                  const SizedBox(width: 5),
                  Text(
                    label,
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w800,
                      color: Colors.white,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _CandidatePipelineCard extends StatelessWidget {
  const _CandidatePipelineCard({
    required this.candidate,
    required this.canManage,
    required this.onChangeStage,
    required this.onReviewTap,
  });

  final Map<String, dynamic> candidate;
  final bool canManage;
  final ValueChanged<String> onChangeStage;
  final VoidCallback onReviewTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final name = (candidate['name'] ?? 'Candidate').toString();
    final jobTitle = (candidate['jobTitle'] ?? 'Open Role').toString();
    final email = (candidate['email'] ?? '').toString();
    final phone = (candidate['phone'] ?? '').toString();
    final stage = (candidate['stage'] ?? 'Applied').toString();
    final referrerName = (candidate['referrerName'] ?? '').toString();
    final refStatus =
        (candidate['referralStatus'] ?? (referrerName.isNotEmpty ? 'Pending' : ''))
            .toString();

    return BusinzGlossCard(
      padding: const EdgeInsets.all(15),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              CircleAvatar(
                radius: 20,
                backgroundColor: scheme.primaryContainer,
                child: Text(
                  initialsOf(name),
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: 13,
                    color: scheme.onPrimaryContainer,
                  ),
                ),
              ),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    Text(
                      jobTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                            fontWeight: FontWeight.w600,
                          ),
                    ),
                  ],
                ),
              ),
              BusinzStatusChip(stage, compact: true),
            ],
          ),
          if (email.isNotEmpty || phone.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              [if (email.isNotEmpty) email, if (phone.isNotEmpty) phone]
                  .join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ],
          if (referrerName.isNotEmpty) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                BusinzStatusChip('Ref $refStatus', compact: true),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: scheme.primaryContainer.withValues(alpha: 0.7),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    'By $referrerName',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: scheme.onPrimaryContainer,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (canManage) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue:
                        _pipelineStages.contains(stage) ? stage : 'Applied',
                    isDense: true,
                    decoration: const InputDecoration(
                      labelText: 'Stage',
                      contentPadding:
                          EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                    ),
                    items: _pipelineStages
                        .map(
                          (s) => DropdownMenuItem(value: s, child: Text(s)),
                        )
                        .toList(),
                    onChanged: (next) {
                      if (next != null && next != stage) {
                        onChangeStage(next);
                      }
                    },
                  ),
                ),
                if (referrerName.isNotEmpty && refStatus == 'Pending') ...[
                  const SizedBox(width: 8),
                  _GlossActionPill(
                    icon: Icons.check_rounded,
                    label: 'Review',
                    onTap: onReviewTap,
                  ),
                ],
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _ReferralCandidateCard extends StatelessWidget {
  const _ReferralCandidateCard({
    required this.candidate,
    required this.canReview,
    required this.onAccept,
    required this.onReject,
    required this.onHire,
  });

  final Map<String, dynamic> candidate;
  final bool canReview;
  final VoidCallback onAccept;
  final VoidCallback onReject;
  final VoidCallback onHire;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final name = (candidate['name'] ?? 'Candidate').toString();
    final jobTitle = (candidate['jobTitle'] ?? 'Open Role').toString();
    final email = (candidate['email'] ?? '').toString();
    final phone = (candidate['phone'] ?? '').toString();
    final referrerName = (candidate['referrerName'] ?? 'Employee').toString();
    final referrerCode = (candidate['referrerEmployeeId'] ?? '').toString();
    final appliedDate = formatDisplayDate(candidate['appliedDate']?.toString());
    final refStatus = (candidate['referralStatus'] ?? 'Pending').toString();
    final stage = (candidate['stage'] ?? 'Applied').toString();
    final notes = (candidate['notes'] ?? '').toString().trim();
    final reviewedBy = (candidate['referralReviewedBy'] ?? '').toString().trim();

    return BusinzGlossCard(
      padding: const EdgeInsets.all(15),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              BusinzGlossIconBadge(
                icon: Icons.person_outline_rounded,
                iconColor: scheme.primary,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelMint),
                size: 42,
                iconSize: 21,
                radius: 13,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      style: const TextStyle(
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      jobTitle,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: scheme.primary,
                      ),
                    ),
                  ],
                ),
              ),
              BusinzStatusChip(refStatus, compact: true),
            ],
          ),
          const SizedBox(height: 10),
          DetailKeyValueRow(
            label: 'Email',
            value: email,
            singleLineValue: true,
          ),
          if (phone.isNotEmpty)
            DetailKeyValueRow(label: 'Phone', value: phone),
          DetailKeyValueRow(
            label: 'Referred By',
            value: referrerCode.isNotEmpty
                ? '$referrerName ($referrerCode)'
                : referrerName,
          ),
          DetailKeyValueRow(label: 'Applied', value: appliedDate),
          DetailKeyValueRow(label: 'Stage', value: stage),
          if (reviewedBy.isNotEmpty)
            DetailKeyValueRow(label: 'Reviewed By', value: reviewedBy),
          if (notes.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              '"$notes"',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    fontStyle: FontStyle.italic,
                  ),
            ),
          ],
          if (canReview) ...[
            const SizedBox(height: 12),
            if (refStatus == 'Pending')
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: onReject,
                      icon: Icon(Icons.close_rounded,
                          size: 16, color: scheme.error),
                      label: Text(
                        'Reject',
                        style: TextStyle(color: scheme.error),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: onAccept,
                      icon: const Icon(Icons.check_rounded, size: 16),
                      label: const Text('Accept'),
                    ),
                  ),
                ],
              )
            else if (refStatus == 'Accepted' && stage != 'Hired')
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: AppTokens.brandEmerald,
                    foregroundColor: Colors.white,
                  ),
                  onPressed: onHire,
                  icon: const Icon(Icons.workspace_premium_rounded, size: 18),
                  label: const Text('Hire as Employee'),
                ),
              ),
          ],
        ],
      ),
    );
  }
}

class _JobOpeningCard extends StatelessWidget {
  const _JobOpeningCard({
    required this.job,
    required this.canManage,
    required this.onReferTap,
    required this.onToggleStatus,
    required this.onDelete,
  });

  final Map<String, dynamic> job;
  final bool canManage;
  final VoidCallback onReferTap;
  final VoidCallback onToggleStatus;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final title = (job['title'] ?? 'Open Role').toString();
    final dept = (job['department'] ?? 'General').toString();
    final location = (job['location'] ?? 'Headquarters').toString();
    final type = (job['type'] ?? 'Full-Time').toString();
    final salary = (job['salaryRange'] ?? '').toString();
    final desc = (job['description'] ?? '').toString();
    final status = (job['status'] ?? 'Active').toString();
    final positions = job['positions'] ?? 1;
    final applicants = job['applicantsCount'] ?? 0;

    return BusinzGlossCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              BusinzGlossIconBadge(
                icon: Icons.work_outline_rounded,
                iconColor: scheme.primary,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                size: 42,
                iconSize: 21,
                radius: 13,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '$dept · $type · $location',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              BusinzStatusChip(status, compact: true),
            ],
          ),
          if (desc.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              desc,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              if (salary.isNotEmpty)
                _MetaTag(icon: Icons.payments_outlined, label: salary),
              _MetaTag(
                icon: Icons.chair_alt_outlined,
                label: '$positions Opening${positions == 1 ? '' : 's'}',
              ),
              _MetaTag(
                icon: Icons.people_outline_rounded,
                label: '$applicants Candidate${applicants == 1 ? '' : 's'}',
              ),
            ],
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: FilledButton.icon(
                  onPressed: onReferTap,
                  icon: const Icon(Icons.person_add_alt_1_rounded, size: 17),
                  label: const Text('Refer for this Role'),
                ),
              ),
              if (canManage) ...[
                const SizedBox(width: 8),
                IconButton.outlined(
                  tooltip:
                      status.toLowerCase() == 'active' ? 'Close Job' : 'Reopen Job',
                  onPressed: onToggleStatus,
                  icon: Icon(
                    status.toLowerCase() == 'active'
                        ? Icons.pause_circle_outline_rounded
                        : Icons.play_circle_outline_rounded,
                    size: 20,
                  ),
                ),
                IconButton.outlined(
                  tooltip: 'Delete Job',
                  onPressed: onDelete,
                  icon: Icon(
                    Icons.delete_outline_rounded,
                    size: 20,
                    color: scheme.error,
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _MetaTag extends StatelessWidget {
  const _MetaTag({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: scheme.surfaceContainer.withValues(alpha: 0.78),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: scheme.primary),
          const SizedBox(width: 4),
          Text(
            label,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
                  fontWeight: FontWeight.w700,
                  color: scheme.onSurface,
                ),
          ),
        ],
      ),
    );
  }
}
