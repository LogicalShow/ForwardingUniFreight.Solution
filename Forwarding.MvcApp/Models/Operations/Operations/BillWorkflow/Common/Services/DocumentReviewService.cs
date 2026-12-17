using System;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Validation;

namespace BillWorkflow.Common.Services
{
    public class DocumentReviewService
    {
        public const int MaximumBillPageSize = 10;
        private readonly int userId;
        private readonly string billOfLadingResultType;
        private readonly string manifestResultType;
        private readonly IBillContextProvider contextProvider;
        private readonly IBillLookupPolicy lookupPolicy;
        private readonly IBillWorkflowStore reviewStore;
        private readonly ICustomerDirectory customers;
        private readonly IPortDirectory ports;
        private readonly IContainerTypeDirectory containerTypes;
        private readonly Dictionary<string, IReferenceHandler> referenceHandlers;

        public DocumentReviewService(
            int userId,
            string billOfLadingResultType,
            string manifestResultType,
            IBillContextProvider contextProvider,
            IBillLookupPolicy lookupPolicy,
            IBillWorkflowStore reviewStore,
            ICustomerDirectory customers,
            IPortDirectory ports,
            IContainerTypeDirectory containerTypes,
            IEnumerable<IReferenceHandler> handlers)
        {
            if (string.IsNullOrWhiteSpace(billOfLadingResultType) || string.IsNullOrWhiteSpace(manifestResultType) ||
                contextProvider == null || lookupPolicy == null || reviewStore == null ||
                customers == null || ports == null || containerTypes == null || handlers == null)
                throw new ArgumentNullException(BillWorkflowMessages.ServiceDependenciesRequired);
            this.userId = userId;
            this.billOfLadingResultType = billOfLadingResultType;
            this.manifestResultType = manifestResultType;
            this.contextProvider = contextProvider;
            this.lookupPolicy = lookupPolicy;
            this.reviewStore = reviewStore;
            this.customers = customers;
            this.ports = ports;
            this.containerTypes = containerTypes;
            referenceHandlers = handlers.ToDictionary(handler => handler.ResolverKey, StringComparer.Ordinal);
        }

        public DocumentReviewSummary GetDocumentReview(Guid extractionId)
        {
            RequireActor();
            if (extractionId == Guid.Empty)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidDocumentReviewRequest, BillWorkflowMessages.DocumentReviewRequestRequired);
            var extraction = reviewStore.GetExtraction(extractionId);
            if (extraction == null)
                throw new DocumentReviewException(DocumentReviewFailure.NotFound,
                    BillWorkflowCodes.DocumentReviewNotFound, BillWorkflowMessages.DocumentReviewNotFound);
            if (extraction.ExtractionStatus != "Completed" || extraction.BillsStatus != "Ready")
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.ExtractionNotReady, BillWorkflowMessages.ExtractionNotReady);
            if (extraction.ResultType != billOfLadingResultType && extraction.ResultType != manifestResultType)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.UnsupportedDocumentType, BillWorkflowMessages.UnsupportedDocumentType);
            if (extraction.EntityName != "Operation" || !extraction.EntityID.HasValue || extraction.EntityID.Value <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.MasterOperationRequired, BillWorkflowMessages.MasterOperationRequired);
            var context = contextProvider.Load(extraction.EntityID.Value.ToString(CultureInfo.InvariantCulture), userId);
            var bills = reviewStore.StartReview(extraction.ID, context, userId);
            return CreateSummary(extraction.ID, bills);
        }

        public BillReviewDetails GetBillReview(Guid billReviewId)
        {
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            var requirements = GetRequirements(review, context);
            var validation = ValidateSavedReferences(review, context, requirements);
            return CreateBillReviewDetails(review, requirements, validation);
        }

        public BillReviewPage GetBillReviews(Guid documentReviewId, int page = 1, int pageSize = 1)
        {
            RequireActor();
            if (documentReviewId == Guid.Empty || page < 1 || pageSize < 1 || pageSize > MaximumBillPageSize)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidBillReviewPage,
                    string.Format(BillWorkflowMessages.BillReviewsRequestRequired, MaximumBillPageSize));

            var result = reviewStore.GetBillReviews(documentReviewId, page, pageSize);
            if (result == null)
                throw new DocumentReviewException(DocumentReviewFailure.NotFound,
                    BillWorkflowCodes.DocumentReviewNotFound, BillWorkflowMessages.DocumentReviewNotFound);

            var context = result.Items.Count > 0 && result.Items.All(item => item.ReviewStatus == BillReviewStatus.Completed)
                ? contextProvider.Load(result.Context.ParentReference, userId) : ValidateCurrentContext(result.Context);
            if (!result.ReviewStarted) ThrowReviewNotStarted();
            var items = new List<BillReviewDetails>();
            foreach (var bill in result.Items)
            {
                var requirements = GetRequirements(bill, context);
                var validation = ValidateSavedReferences(bill, context, requirements);
                items.Add(CreateBillReviewDetails(bill, requirements, validation));
            }
            return new BillReviewPage
            {
                Page = result.Page, PageSize = result.PageSize, TotalCount = result.TotalCount, Items = items
            };
        }

        public BillReferenceStepResolution ResolveReferences(Guid billReviewId, int expectedVersion, string stepKey)
        {
            if (billReviewId == Guid.Empty || expectedVersion <= 0 || string.IsNullOrWhiteSpace(stepKey))
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidReferenceResolutionRequest, BillWorkflowMessages.ReferenceResolutionRequestRequired);

            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            ValidateBillReviewVersion(review.Version, expectedVersion);
            RequireBillReadyForReferences(review);
            var requirements = GetRequirements(review, context);
            var stepRequirements = GetStepRequirements(requirements, stepKey);
            var lookups = new List<BillReferenceResolution>();
            foreach (var requirement in stepRequirements)
            {
                var result = GetReferenceHandler(requirement.ResolverKey).Resolve(requirement, context, userId);
                lookups.Add(CreateLookupResolution(requirement, result));
            }
            ValidateCurrentContext(context);

            return new BillReferenceStepResolution
            {
                BillReviewId = review.BillReviewId,
                Version = review.Version,
                StepKey = stepKey,
                Lookups = lookups.AsReadOnly()
            };
        }

        public CustomerLookupPage SearchCustomers(Guid billReviewId, string lookupKey, string searchText,
            int page, int pageSize)
        {
            ReferenceSearchRules.ValidateSearch(searchText, page, pageSize);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            RequireBillReadyForReferences(review);
            var requirements = GetRequirements(review, context);
            var customerRequirement = GetCustomerRequirement(requirements, lookupKey);
            var result = customers.Search(searchText.Trim(), page, pageSize, customerRequirement.SourceParty,
                context, userId);
            ValidateCurrentContext(context);
            return result;
        }

        public PortLookupPage SearchPorts(Guid billReviewId, string searchText, int page, int pageSize)
        {
            ReferenceSearchRules.ValidateSearch(searchText, page, pageSize);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            RequireBillReadyForReferences(review);
            var result = ports.Search(searchText.Trim(), page, pageSize, context, userId);
            ValidateCurrentContext(context);
            return result;
        }

        public ContainerTypeLookupPage SearchContainerTypes(Guid billReviewId, string searchText, int page, int pageSize)
        {
            ReferenceSearchRules.ValidateSearch(searchText, page, pageSize);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            RequireBillReadyForReferences(review);
            var result = containerTypes.Search(searchText.Trim(), page, pageSize, context, userId);
            ValidateCurrentContext(context);
            return result;
        }

        public SubmitReferenceStepResult SubmitReferenceStep(Guid billReviewId, int expectedVersion, string stepKey,
            IReadOnlyList<BillReferenceSelection> selections)
        {
            var progress = SaveReferenceStep(billReviewId, expectedVersion, stepKey, selections);
            return ResolveNextReferenceStep(progress);
        }

        public BillReviewDetails ConfirmReferences(Guid billReviewId, int expectedVersion, bool rememberAlias = true)
        {
            if (billReviewId == Guid.Empty || expectedVersion <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidReferenceConfirmationRequest, BillWorkflowMessages.ConfirmationRequestRequired);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            ValidateBillReviewVersion(review.Version, expectedVersion);
            RequireReadableBill(review);
            RequireEditableReview(review);
            RequireNoBlockingBillIssues(review);
            var requirements = GetRequirements(review, context);
            var validation = ValidateSavedReferences(review, context, requirements);
            var referenceIssues = new List<ValidationIssue>();
            foreach (var requirement in requirements)
                referenceIssues.AddRange(GetReferenceSelectionIssues(requirement,
                    FindResolution(validation.ValidReferences, requirement) != null));
            var issues = GetConfirmationIssues(validation.Issues, referenceIssues);
            var savedReferences = review.ReferenceResolutions ?? new List<ReferenceResolution>();
            if (savedReferences.Count != validation.ValidReferences.Count &&
                !issues.Any(issue => issue.Code == BillWorkflowCodes.SavedReferenceNotAvailable))
                issues.Add(new ValidationIssue
                {
                    Code = BillWorkflowCodes.SavedReferenceNotAvailable,
                    FieldPath = ValidationIssue.ResolvedReferencePath(),
                    Message = BillWorkflowMessages.SavedReferencesChanged
                });
            if (issues.Count > 0)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict, BillWorkflowCodes.BillReviewNotReady,
                    BillWorkflowMessages.BillReviewNotReady, issues);

            ValidateCurrentContext(context);
            var confirmation = new BillReferenceConfirmation
            {
                BillReviewId = review.BillReviewId,
                RememberAlias = rememberAlias
            };
            var confirmed = reviewStore.ConfirmReferences(confirmation, expectedVersion, userId);
            var confirmedValidation = ValidateSavedReferences(confirmed, context, requirements);
            return CreateBillReviewDetails(confirmed, requirements, confirmedValidation);
        }

        public ConfirmedBill GetConfirmedBill(Guid billReviewId, int expectedVersion)
        {
            if (billReviewId == Guid.Empty || expectedVersion <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidConfirmedBillRequest, BillWorkflowMessages.ConfirmedBillRequestRequired);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            RequireReadableBill(review);
            ValidateBillReviewVersion(review.Version, expectedVersion);
            RequireReferencesConfirmed(review);
            ValidateReferencesForWrite(review, context);

            // Eligibility checks can take time. Reload before handing the approved version to Phase 3.
            review = LoadBillReview(billReviewId, out context);
            ValidateBillReviewVersion(review.Version, expectedVersion);
            RequireReferencesConfirmed(review);
            var requirements = GetRequirements(review, context);
            return new ConfirmedBill
            {
                DocumentReviewId = review.DocumentReviewId,
                BillReviewId = review.BillReviewId,
                Version = review.Version,
                Context = context,
                Bill = review.Bill,
                ReferenceResolutions = review.ReferenceResolutions.Where(result => HasValidSelection(result) &&
                    requirements.Any(requirement => MatchesRequirement(result, requirement))).ToList(),
                ReferencesConfirmedBy = review.ReferencesConfirmedBy.Value,
                ReferencesConfirmedAt = review.ReferencesConfirmedAt.Value
            };
        }

        private BillReviewValidation ValidateSavedReferences(BillReviewState review, BillContext context,
            List<BillLookupRequirement> requirements)
        {
            var stored = review.ReferenceResolutions ?? new List<ReferenceResolution>();
            // An inserted bill is a historical result; later master-data edits do not
            // remove its accepted selections or send it back into reference resolution.
            if (review.ReviewStatus == BillReviewStatus.Completed)
                return new BillReviewValidation { ValidReferences = stored, Issues = review.Issues };
            var valid = new List<ReferenceResolution>();
            var issues = new List<ValidationIssue>();
            foreach (var requirement in requirements)
            {
                var matches = stored.Where(result => result != null && result.Reference != null &&
                    result.Reference.LookupKey == requirement.LookupKey).ToList();
                if (matches.Count == 0) continue;
                var saved = matches[0];
                ReferenceOption selected = null;
                if (matches.Count == 1 && HasValidSelection(saved) && MatchesRequirement(saved, requirement))
                    selected = GetReferenceHandler(requirement.ResolverKey).GetById(
                        saved.Reference.Id.Value, requirement, context, userId);
                if (selected == null)
                {
                    issues.Add(new ValidationIssue
                    {
                        Code = BillWorkflowCodes.SavedReferenceNotAvailable,
                        FieldPath = ValidationIssue.ResolvedReferencePath(requirement.LookupKey),
                        Message = string.Format(BillWorkflowMessages.SavedReferenceNotAvailable, requirement.DisplayName)
                    });
                    continue;
                }
                valid.Add(new ReferenceResolution
                {
                    Reference = new BillReferenceSummary(requirement.LookupKey, requirement.Role, selected.Id, selected.Name),
                    ResolverKey = saved.ResolverKey, SourceParty = saved.SourceParty, Source = CopySource(saved.Source),
                    SearchValue = saved.SearchValue, ResolutionMethod = saved.ResolutionMethod,
                    ConfirmedBy = saved.ConfirmedBy, ConfirmedAt = saved.ConfirmedAt
                });
            }
            var reviewIssues = GetReviewIssues(review.Issues, requirements, valid);
            reviewIssues.AddRange(issues);
            return new BillReviewValidation { ValidReferences = valid, Issues = reviewIssues };
        }

        private BillReviewProgress SaveReferenceStep(Guid billReviewId, int expectedVersion, string stepKey,
            IReadOnlyList<BillReferenceSelection> selections)
        {
            if (billReviewId == Guid.Empty || expectedVersion <= 0 || string.IsNullOrWhiteSpace(stepKey) ||
                selections == null || selections.Count == 0 || selections.Any(selection => selection == null))
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidSubmitReferenceStepRequest, BillWorkflowMessages.SubmitReferenceStepRequestRequired);
            BillContext context;
            var review = LoadBillReview(billReviewId, out context);
            ValidateBillReviewVersion(review.Version, expectedVersion);
            RequireReadableBill(review);
            RequireEditableReview(review);
            RequireNoBlockingBillIssues(review);
            var requirements = GetRequirements(review, context);
            var stepRequirements = GetStepRequirements(requirements, stepKey);
            var resolutions = ValidateStepSelections(selections, stepRequirements, context);

            ValidateCurrentContext(context);
            var update = new BillReferenceStepUpdate
            {
                BillReviewId = review.BillReviewId,
                ReferenceResolutions = resolutions
            };
            var saved = reviewStore.SaveReferenceStep(update, expectedVersion, userId);
            return CreateProgress(saved, requirements, saved.ReferenceResolutions);
        }

        private List<ReferenceResolution> ValidateStepSelections(IReadOnlyList<BillReferenceSelection> selections,
            List<BillLookupRequirement> requirements, BillContext context)
        {
            // A step is submitted in full, including when editing an already saved group.
            if (selections.Count != requirements.Count ||
                selections.Select(selection => selection.LookupKey).Distinct(StringComparer.Ordinal).Count() != selections.Count)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidSubmitReferenceStepRequest, BillWorkflowMessages.SubmitReferenceStepRequestRequired);

            var resolutions = new List<ReferenceResolution>();
            var issues = new List<ValidationIssue>();
            for (var index = 0; index < selections.Count; index++)
            {
                var selection = selections[index];
                var requirement = ValidateReferenceSelection(selection, requirements);
                var handler = GetReferenceHandler(requirement.ResolverKey);
                var selected = handler.GetById(selection.Id, requirement, context, userId);
                if (selected == null)
                {
                    var fieldPath = "Selections[" + index.ToString(CultureInfo.InvariantCulture) + "].Id";
                    issues.Add(handler.CreateNotAvailableIssue(fieldPath));
                    continue;
                }
                ValidateResolutionMethod(requirement, context, selected.Id, selection.ResolutionMethod);
                resolutions.Add(CreateResolution(requirement, selected, selection.ResolutionMethod));
            }
            if (issues.Count > 0)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict, BillWorkflowCodes.BillReviewNotReady,
                    BillWorkflowMessages.BillReviewNotReady, issues);
            return resolutions;
        }

        private SubmitReferenceStepResult ResolveNextReferenceStep(BillReviewProgress progress)
        {
            return new SubmitReferenceStepResult
            {
                Progress = progress,
                NextResolution = progress.NextStepKey == null ? null :
                    ResolveReferences(progress.BillReviewId, progress.Version, progress.NextStepKey)
            };
        }

        private static BillReviewProgress CreateProgress(BillReviewState review,
            List<BillLookupRequirement> requirements, IEnumerable<ReferenceResolution> resolutions)
        {
            // Completed decisions are historical snapshots, not current source requirements.
            var references = resolutions.Where(result => HasValidSelection(result) &&
                (review.ReviewStatus == BillReviewStatus.Completed ||
                 requirements.Any(requirement => MatchesRequirement(result, requirement))))
                .Select(result => new ResolvedReference(result.Reference.LookupKey, result.Reference.Role,
                    result.Reference.Id.Value, result.Reference.Name, result.ResolutionMethod,
                    result.SearchValue, result.SourceParty)).ToList().AsReadOnly();
            var next = review.ReviewStatus >= BillReviewStatus.ReferencesConfirmed ? null :
                requirements.FirstOrDefault(requirement => requirement.IsRequired &&
                    !references.Any(reference => reference.LookupKey == requirement.LookupKey));
            return new BillReviewProgress
            {
                BillReviewId = review.BillReviewId, Version = review.Version, ReviewStatus = review.ReviewStatus,
                ReferenceSteps = requirements.GroupBy(requirement => requirement.StepKey, StringComparer.Ordinal)
                    .Select(step => new BillReferenceStep
                    {
                        StepKey = step.Key,
                        Lookups = step.Select(requirement => new BillReferenceLookup
                        {
                            LookupKey = requirement.LookupKey, Role = requirement.Role,
                            SearchValue = requirement.SearchValue,
                            Source = CopySource(requirement.Source)
                        }).ToList().AsReadOnly()
                    }).ToList().AsReadOnly(),
                ResolvedReferences = references, NextStepKey = next == null ? null : next.StepKey
            };
        }

        private static BillReviewDetails CreateBillReviewDetails(BillReviewState review,
            List<BillLookupRequirement> requirements, BillReviewValidation validation)
        {
            var progress = CreateProgress(review, requirements, validation.ValidReferences);
            return new BillReviewDetails
            {
                DocumentReviewId = review.DocumentReviewId, BillReviewId = review.BillReviewId,
                BillIndex = review.BillIndex, Version = review.Version, ReviewStatus = review.ReviewStatus,
                CreatedOperationID = review.CreatedOperationID,
                Bill = review.Bill, Issues = validation.Issues,
                ReferenceSteps = progress.ReferenceSteps, ResolvedReferences = progress.ResolvedReferences,
                NextStepKey = progress.NextStepKey
            };
        }

        private static DocumentReviewSummary CreateSummary(Guid extractionId, IReadOnlyList<BillReviewState> bills)
        {
            return new DocumentReviewSummary
            {
                DocumentReviewId = extractionId,
                BillReviews = bills.Select(item => new BillReviewSummary
                {
                    BillReviewId = item.BillReviewId,
                    BillIndex = item.BillIndex,
                    ReviewStatus = item.ReviewStatus,
                    Version = item.Version,
                    BillOfLadingNumber = item.Bill == null ? null : item.Bill.BillOfLadingNumber,
                    ShipperName = item.Bill == null ? null : item.Bill.ShipperName,
                    ConsigneeName = item.Bill == null ? null : item.Bill.ConsigneeName,
                    PortOfLoading = item.Bill == null ? null : item.Bill.PortOfLoading,
                    PortOfDischarge = item.Bill == null ? null : item.Bill.PortOfDischarge,
                    ContainerCount = item.Bill == null ? (int?)null : item.Bill.Containers.Count
                }).ToList()
            };
        }

        // Reference requirements, matching and selection validation.
        private List<BillLookupRequirement> GetRequirements(BillReviewState review, BillContext context)
        {
            if (review.Bill == null) return new List<BillLookupRequirement>();
            var requirements = lookupPolicy.GetRequirements(review.Bill, context).ToList();
            if (requirements.Any(requirement => requirement == null || string.IsNullOrWhiteSpace(requirement.StepKey) ||
                string.IsNullOrWhiteSpace(requirement.LookupKey) ||
                string.IsNullOrWhiteSpace(requirement.Role) || string.IsNullOrWhiteSpace(requirement.ResolverKey) ||
                string.IsNullOrWhiteSpace(requirement.DisplayName) || requirement.Source == null ||
                string.IsNullOrWhiteSpace(requirement.Source.FieldPath) || requirement.Source.ItemIndexes == null) ||
                requirements.Select(requirement => requirement.LookupKey).Distinct(StringComparer.Ordinal).Count() != requirements.Count)
                throw new InvalidOperationException(BillWorkflowMessages.LookupRequirementsInvalid);
            foreach (var requirement in requirements) GetReferenceHandler(requirement.ResolverKey);
            return requirements;
        }

        private static List<BillLookupRequirement> GetStepRequirements(IEnumerable<BillLookupRequirement> requirements,
            string stepKey)
        {
            var step = requirements.Where(requirement => requirement.StepKey == stepKey).ToList();
            if (step.Count == 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.ReferenceStepNotAvailable, BillWorkflowMessages.ReferenceStepNotAvailable);
            return step;
        }

        private static BillReferenceResolution CreateLookupResolution(BillLookupRequirement requirement,
            ReferenceMatchResult result)
        {
            return new BillReferenceResolution
            {
                LookupKey = requirement.LookupKey,
                Role = requirement.Role,
                SourceParty = requirement.SourceParty,
                SearchValue = requirement.SearchValue,
                Source = CopySource(requirement.Source),
                ResolutionMethod = result.ResolutionMethod,
                Match = result.Match,
                CandidateSearchLimited = result.CandidateSearchLimited,
                Candidates = result.Candidates.Select(candidate => new ReferenceOption
                {
                    Id = candidate.Id, Code = candidate.Code, Name = candidate.Name, LocalName = candidate.LocalName
                }).ToList()
            };
        }

        private static BillLookupRequirement GetCustomerRequirement(IEnumerable<BillLookupRequirement> requirements,
            string lookupKey)
        {
            var customerRequirement = requirements.SingleOrDefault(requirement => requirement.LookupKey == lookupKey);
            if (customerRequirement == null || customerRequirement.ResolverKey != ResolverKeys.Customer ||
                !ReferenceRoles.IsCustomerParty(customerRequirement.SourceParty))
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.CustomerLookupRequired, BillWorkflowMessages.CustomerLookupRequired);
            return customerRequirement;
        }

        private IReferenceHandler GetReferenceHandler(string resolverKey)
        {
            IReferenceHandler handler;
            if (referenceHandlers.TryGetValue(resolverKey, out handler)) return handler;
            throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                BillWorkflowCodes.ReferenceResolverNotAvailable, BillWorkflowMessages.ReferenceResolverNotAvailable);
        }

        private ReferenceResolution CreateResolution(BillLookupRequirement requirement, ReferenceOption selected,
            ResolutionMethod method)
        {
            return new ReferenceResolution
            {
                Reference = new BillReferenceSummary(requirement.LookupKey, requirement.Role, selected.Id, selected.Name),
                ResolverKey = requirement.ResolverKey,
                SourceParty = requirement.SourceParty,
                Source = CopySource(requirement.Source),
                SearchValue = requirement.SearchValue,
                ResolutionMethod = method,
                ConfirmedBy = userId,
                ConfirmedAt = DateTime.Now
            };
        }

        private static BillLookupRequirement ValidateReferenceSelection(BillReferenceSelection selection,
            List<BillLookupRequirement> requirements)
        {
            if (string.IsNullOrWhiteSpace(selection.LookupKey) || selection.Id <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidReferenceSelection, BillWorkflowMessages.ReferenceSelectionRequired);
            if (!Enum.IsDefined(typeof(ResolutionMethod), selection.ResolutionMethod))
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidResolutionMethod, BillWorkflowMessages.InvalidResolutionMethod);
            var requirement = requirements.SingleOrDefault(item => item.LookupKey == selection.LookupKey);
            if (requirement == null)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.ReferenceLookupNotAvailable, BillWorkflowMessages.ReferenceLookupNotAvailable);
            return requirement;
        }

        private void ValidateResolutionMethod(BillLookupRequirement requirement, BillContext context,
            int referenceId, ResolutionMethod method)
        {
            if (method == ResolutionMethod.ManualSelection) return;

            // This verifies consistency with current matching, not a historical UI click or saved search snapshot.
            var current = GetReferenceHandler(requirement.ResolverKey).Resolve(requirement, context, userId);
            bool valid;
            if (method == ResolutionMethod.SuggestedSelection)
                valid = current.Match == null &&
                    current.Candidates.Any(candidate => candidate.Id == referenceId);
            else
                valid = current.Match != null && current.Match.Id == referenceId &&
                    current.ResolutionMethod == method;
            if (!valid)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict, BillWorkflowCodes.ReferenceResolutionChanged,
                    BillWorkflowMessages.ReferenceResolutionChanged);
        }

        private static List<ValidationIssue> GetReferenceSelectionIssues(BillLookupRequirement requirement,
            bool hasSelection)
        {
            var issues = new List<ValidationIssue>();
            if (!hasSelection && requirement.IsRequired)
                issues.Add(new ValidationIssue
                {
                    Code = BillWorkflowCodes.ReferenceRequired,
                    FieldPath = ValidationIssue.ResolvedReferencePath(requirement.LookupKey),
                    Message = string.Format(BillWorkflowMessages.ReferenceRequired, requirement.DisplayName)
                });
            return issues;
        }

        private static List<ValidationIssue> GetReviewIssues(IEnumerable<ValidationIssue> storedIssues,
            IEnumerable<BillLookupRequirement> requirements, IEnumerable<ReferenceResolution> resolutions)
        {
            var issues = storedIssues.Where(issue => issue.Code != BillWorkflowCodes.ReferenceSearchValueMissing &&
                issue.Code != BillWorkflowCodes.SavedReferenceNotAvailable).ToList();
            foreach (var requirement in requirements)
            {
                if (!requirement.IsRequired || HasValidSelection(FindResolution(resolutions, requirement))) continue;

                if (!ReferenceSearchRules.HasSearchValue(requirement.SearchValue))
                    issues.Add(new ValidationIssue
                    {
                        Code = BillWorkflowCodes.ReferenceSearchValueMissing,
                        FieldPath = requirement.Source.FieldPath,
                        Message = string.Format(BillWorkflowMessages.ReferenceSearchValueMissing, requirement.DisplayName)
                    });
            }
            return issues;
        }

        private static List<ValidationIssue> GetConfirmationIssues(IEnumerable<ValidationIssue> billIssues,
            IEnumerable<ValidationIssue> referenceIssues)
        {
            var issues = billIssues.Where(issue => issue.Code != BillWorkflowCodes.ReferenceSearchValueMissing).ToList();
            issues.AddRange(referenceIssues);
            return issues;
        }

        private void ValidateReferencesForWrite(BillReviewState review, BillContext context)
        {
            var requirements = GetRequirements(review, context);
            var issues = GetReviewIssues(review.Issues, requirements, review.ReferenceResolutions);
            if (issues.Count > 0)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.BillFieldsNeedCorrection, string.Format(BillWorkflowMessages.BillFieldsNeedCorrection,
                        string.Join(" ", issues.Select(issue => issue.Message).Distinct())));

            foreach (var requirement in requirements)
            {
                var result = FindResolution(review.ReferenceResolutions, requirement);
                if (!HasValidSelection(result))
                {
                    if (requirement.IsRequired)
                        throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                            BillWorkflowCodes.RequiredReferencesNotConfirmed,
                            string.Format(BillWorkflowMessages.RequiredReferencesNotConfirmed, requirement.DisplayName));
                    continue;
                }
                var handler = GetReferenceHandler(requirement.ResolverKey);
                if (handler.GetById(result.Reference.Id.Value, requirement, context, userId) == null)
                {
                    var issue = handler.CreateNotAvailableIssue(ValidationIssue.ResolvedReferencePath(requirement.LookupKey));
                    throw new DocumentReviewException(DocumentReviewFailure.NotFound,
                        issue.Code, issue.Message);
                }
            }
        }

        private static void RequireReferencesConfirmed(BillReviewState review)
        {
            if (review.ReviewStatus != BillReviewStatus.ReferencesConfirmed ||
                !review.ReferencesConfirmedBy.HasValue || !review.ReferencesConfirmedAt.HasValue)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.ReferencesNotConfirmed, BillWorkflowMessages.ReferencesNotConfirmed);
        }

        private static bool HasValidSelection(ReferenceResolution result)
        {
            return result != null && result.Reference != null && result.Reference.Id > 0 &&
                result.ResolutionMethod.HasValue && Enum.IsDefined(typeof(ResolutionMethod), result.ResolutionMethod.Value);
        }

        private static bool MatchesRequirement(ReferenceResolution result, BillLookupRequirement requirement)
        {
            return result != null && result.Reference != null &&
                result.Reference.LookupKey == requirement.LookupKey && result.Reference.Role == requirement.Role &&
                result.ResolverKey == requirement.ResolverKey &&
                result.SourceParty == requirement.SourceParty && MatchesSource(result.Source, requirement.Source) &&
                string.Equals(result.SearchValue, requirement.SearchValue, StringComparison.Ordinal);
        }

        private static bool MatchesSource(BillLookupSource saved, BillLookupSource current)
        {
            return saved != null && current != null && saved.FieldPath == current.FieldPath &&
                saved.ItemIndexes != null && current.ItemIndexes != null &&
                saved.ItemIndexes.SequenceEqual(current.ItemIndexes);
        }

        private static BillLookupSource CopySource(BillLookupSource source)
        {
            if (source == null) return null;
            return new BillLookupSource(source.FieldPath)
            {
                ItemIndexes = source.ItemIndexes == null ? null : new List<int>(source.ItemIndexes)
            };
        }

        private static ReferenceResolution FindResolution(IEnumerable<ReferenceResolution> resolutions, BillLookupRequirement requirement)
        {
            return resolutions.SingleOrDefault(result => MatchesRequirement(result, requirement));
        }

        private BillReviewState LoadBillReview(Guid billReviewId, out BillContext context)
        {
            RequireActor();
            if (billReviewId == Guid.Empty)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.BillReviewIdRequired, BillWorkflowMessages.BillReviewIdRequired);

            var review = reviewStore.GetBillReview(billReviewId);
            if (review == null)
                throw new DocumentReviewException(DocumentReviewFailure.NotFound,
                    BillWorkflowCodes.BillReviewNotFound, BillWorkflowMessages.BillReviewNotFound);
            context = review.ReviewStatus == BillReviewStatus.Completed
                ? contextProvider.Load(review.Context.ParentReference, userId) : ValidateCurrentContext(review.Context);
            if (review.ReviewStatus == BillReviewStatus.NotStarted) ThrowReviewNotStarted();
            return review;
        }

        private BillContext ValidateCurrentContext(BillContext context)
        {
            var current = contextProvider.Load(context.ParentReference, userId);
            if (context.Version == null) return current;
            if (current.Version != context.Version || current.Direction != context.Direction)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.MasterContextChanged, BillWorkflowMessages.MasterContextChanged);
            return current;
        }

        private void RequireActor()
        {
            if (userId <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.Forbidden,
                    BillWorkflowCodes.UserRequired, BillWorkflowMessages.UserRequired);
        }

        private static void ThrowReviewNotStarted()
        {
            throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                BillWorkflowCodes.ReviewNotStarted, BillWorkflowMessages.ReviewNotStarted);
        }

        private static void RequireReadableBill(BillReviewState review)
        {
            if (review.Bill == null)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.BillReviewNotReady, BillWorkflowMessages.BillReviewNotReady, review.Issues);
        }

        private static void RequireEditableReview(BillReviewState review)
        {
            if (review.ReviewStatus >= BillReviewStatus.ReferencesConfirmed)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.ReferencesAlreadyConfirmed, BillWorkflowMessages.ReferencesAlreadyConfirmed);
        }

        private static void RequireBillReadyForReferences(BillReviewState review)
        {
            RequireReadableBill(review);
            RequireNoBlockingBillIssues(review);
        }

        private static void RequireNoBlockingBillIssues(BillReviewState review)
        {
            var blockingIssues = review.Issues.Where(issue => issue.Code != BillWorkflowCodes.ReferenceSearchValueMissing &&
                issue.Code != BillWorkflowCodes.SavedReferenceNotAvailable).ToList();
            if (blockingIssues.Count > 0)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.BillFieldsNeedCorrection, BillWorkflowMessages.BillIssuesBlockReferences, blockingIssues);
        }

        private static void ValidateBillReviewVersion(int version, int expectedVersion)
        {
            if (version != expectedVersion)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.BillReviewVersionChanged, BillWorkflowMessages.BillReviewVersionChanged);
        }

    }
}
