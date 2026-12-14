using System;
using System.Collections.Generic;
using BillWorkflow.Common.Contracts;

namespace BillWorkflow.Common.Abstractions
{
    public interface IBillExtractionAdapter
    {
        StoredBillReadResult ReadStoredBill(string billJson, string billWithConfidenceJson);
    }

    public interface IBillContextProvider
    {
        BillContext Load(string parentReference, int actingUserId);
    }

    public interface IBillLookupPolicy
    {
        IReadOnlyList<BillLookupRequirement> GetRequirements(BillOfLading bill, BillContext context);
    }

    public interface IBillWorkflowStore
    {
        StoredExtraction GetExtraction(Guid extractionId);
        IReadOnlyList<BillReviewState> StartReview(Guid extractionId, BillContext context, int actingUserId);
        BillReviewState GetBillReview(Guid billReviewId);
        BillReviewStatePage GetBillReviews(Guid documentReviewId, int page, int pageSize);
        BillReviewState SaveReferenceStep(BillReferenceStepUpdate update, int expectedVersion, int actingUserId);
        BillReviewState ConfirmReferences(BillReferenceConfirmation confirmation, int expectedVersion, int actingUserId);
    }

    public interface IReferenceResolver
    {
        ReferenceMatchResult Resolve(BillLookupRequirement requirement, BillContext context, int actingUserId);
    }

    public interface IReferenceHandler
    {
        string ResolverKey { get; }
        ReferenceMatchResult Resolve(BillLookupRequirement requirement, BillContext context, int userId);
        ReferenceOption GetById(int id, BillLookupRequirement requirement, BillContext context, int userId);
        ValidationIssue CreateNotAvailableIssue(BillLookupRequirement requirement);
    }

    public interface ICustomerDirectory
    {
        IReadOnlyList<CustomerRecord> FindExactMatches(string name, string sourceParty,
            BillContext context, int actingUserId);
        CustomerSearchResult FindCandidates(string name, string sourceParty,
            BillContext context, int actingUserId);
        CustomerLookupPage Search(string searchText, int page, int pageSize, string sourceParty,
            BillContext context, int actingUserId);
        CustomerRecord GetById(int customerId, string sourceParty, BillContext context, int actingUserId);
    }

    public interface IPortDirectory
    {
        IReadOnlyList<PortRecord> FindExactMatches(string value, BillContext context, int actingUserId);
        PortSearchResult FindCandidates(string value, BillContext context, int actingUserId);
        PortLookupPage Search(string searchText, int page, int pageSize, BillContext context, int actingUserId);
        PortRecord GetById(int portId, BillContext context, int actingUserId);
    }

    public interface IContainerTypeDirectory
    {
        IReadOnlyList<ContainerTypeRecord> FindExactMatches(string value, BillContext context, int actingUserId);
        ContainerTypeSearchResult FindCandidates(string value, BillContext context, int actingUserId);
        ContainerTypeLookupPage Search(string searchText, int page, int pageSize, BillContext context, int actingUserId);
        ContainerTypeRecord GetById(int containerTypeId, BillContext context, int actingUserId);
    }
}
