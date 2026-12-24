import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme.dart';
import '../../core/widgets/pa_widgets.dart';
import '../../l10n/app_localizations.dart';
import '../auth/auth_controller.dart';

/// A school that asked to add one of the parent's children, or already has.
class SchoolEnrollment {
  const SchoolEnrollment({
    required this.id,
    required this.childName,
    required this.schoolName,
    required this.approved,
    this.schoolAddress,
    this.grade,
  });

  factory SchoolEnrollment.fromJson(Map<String, dynamic> json) {
    return SchoolEnrollment(
      id: json['id'] as String,
      childName: json['childName'] as String? ?? '',
      schoolName: json['schoolName'] as String? ?? '',
      schoolAddress: json['schoolAddress'] as String?,
      grade: (json['grade'] as num?)?.toInt(),
      approved: json['status'] == 'approved',
    );
  }

  final String id;
  final String childName;
  final String schoolName;
  final String? schoolAddress;
  final int? grade;
  final bool approved;
}

/// The primary parent approves or declines school requests, or leaves a school.
class SchoolEnrollmentsScreen extends ConsumerStatefulWidget {
  const SchoolEnrollmentsScreen({super.key});

  @override
  ConsumerState<SchoolEnrollmentsScreen> createState() =>
      _SchoolEnrollmentsScreenState();
}

class _SchoolEnrollmentsScreenState
    extends ConsumerState<SchoolEnrollmentsScreen> {
  List<SchoolEnrollment> _items = [];
  bool _loading = true;
  bool _loadFailed = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    try {
      final data =
          await ref.read(apiClientProvider).get('/api/v1/school-enrollments');
      if (!mounted) return;
      setState(() {
        _items = (data['enrollments'] as List<dynamic>? ?? [])
            .whereType<Map<String, dynamic>>()
            .map(SchoolEnrollment.fromJson)
            .toList();
        _loading = false;
        _loadFailed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _loadFailed = true;
      });
    }
  }

  Future<bool> _confirm(String title, String body, String action) async {
    final l10n = AppLocalizations.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            key: const Key('school_confirm'),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(action),
          ),
        ],
      ),
    );
    return ok == true && mounted;
  }

  Future<void> _decide(SchoolEnrollment item, String action) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('/api/v1/school-enrollments/${item.id}/$action');
      await _load();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(l10n.schoolActionFailed)),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _approve(SchoolEnrollment item) async {
    final l10n = AppLocalizations.of(context);
    if (await _confirm(
      l10n.schoolApproveTitle(item.schoolName),
      l10n.schoolApproveBody(item.childName),
      l10n.schoolApproveAction,
    )) {
      await _decide(item, 'approve');
    }
  }

  Future<void> _leave(SchoolEnrollment item) async {
    final l10n = AppLocalizations.of(context);
    if (await _confirm(
      l10n.schoolLeaveTitle(item.schoolName),
      l10n.schoolLeaveBody(item.childName),
      l10n.schoolLeaveAction,
    )) {
      await _decide(item, 'leave');
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        leadingWidth: PaScreenHeader.appBarLeadingWidth,
        titleSpacing: PaScreenHeader.appBarTitleSpacing,
        leading: paAppBarLeading(context),
        title: Text(l10n.schoolEnrollmentsTitle),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(AppSpacing.md),
                children: [
                  if (_loadFailed)
                    PaSectionCard(
                      child: Column(
                        children: [
                          Text(l10n.schoolLoadFailed),
                          TextButton(
                            key: const Key('school_retry'),
                            onPressed: _load,
                            child: Text(l10n.retryAction),
                          ),
                        ],
                      ),
                    )
                  else if (_items.isEmpty)
                    PaEmptyState(
                      icon: Icons.school_rounded,
                      title: l10n.schoolEmptyTitle,
                      message: l10n.schoolEmptyBody,
                    )
                  else
                    for (final item in _items)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: _card(l10n, item),
                      ),
                ],
              ),
            ),
    );
  }

  Widget _card(AppLocalizations l10n, SchoolEnrollment item) {
    final address = item.schoolAddress?.trim() ?? '';
    final child = item.grade == null
        ? item.childName
        : l10n.schoolChildWithGrade(item.childName, item.grade!);
    return PaSectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            item.schoolName,
            style: Theme.of(context)
                .textTheme
                .titleMedium
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          if (address.isNotEmpty) Text(address),
          const SizedBox(height: 6),
          Text(
            item.approved
                ? l10n.schoolApprovedFor(child)
                : l10n.schoolRequestFor(child),
          ),
          const SizedBox(height: 12),
          if (item.approved)
            OutlinedButton(
              key: Key('school_leave_${item.id}'),
              onPressed: _busy ? null : () => _leave(item),
              child: Text(l10n.schoolLeaveAction),
            )
          else
            Wrap(
              spacing: 12,
              runSpacing: 8,
              children: [
                FilledButton(
                  key: Key('school_approve_${item.id}'),
                  onPressed: _busy ? null : () => _approve(item),
                  child: Text(l10n.schoolApproveAction),
                ),
                OutlinedButton(
                  key: Key('school_decline_${item.id}'),
                  onPressed: _busy ? null : () => _decide(item, 'decline'),
                  child: Text(l10n.schoolDeclineAction),
                ),
              ],
            ),
        ],
      ),
    );
  }
}
