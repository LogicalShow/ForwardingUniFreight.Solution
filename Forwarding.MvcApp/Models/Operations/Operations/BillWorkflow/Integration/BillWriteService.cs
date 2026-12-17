using System;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Services;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    public class BillWriteService
    {
        private readonly int userId;
        private readonly DocumentReviewService reviewService;
        private readonly BillWritePreparationService preparationService;
        private readonly BillWriteStore writeStore;

        public BillWriteService(int userId, DocumentReviewService reviewService,
            BillWritePreparationService preparationService, BillWriteStore writeStore)
        {
            if (reviewService == null || preparationService == null || writeStore == null)
                throw new ArgumentNullException(BillWorkflowMessages.ServiceDependenciesRequired);
            this.userId = userId;
            this.reviewService = reviewService;
            this.preparationService = preparationService;
            this.writeStore = writeStore;
        }

        public BillCompletionResult CompleteBill(Guid billReviewId, int expectedVersion)
        {
            if (billReviewId == Guid.Empty || expectedVersion <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidBillCompletionRequest, BillWorkflowMessages.InvalidBillCompletionRequest);

            // Authorize reads/retries through the same operation visibility rules as review.
            var review = reviewService.GetBillReview(billReviewId);
            if (review.ReviewStatus == BillReviewStatus.Completed)
                return writeStore.GetCompletionResult(billReviewId);

            var writeSet = preparationService.Prepare(billReviewId, expectedVersion);
            return writeStore.Insert(writeSet, userId);
        }
    }
}
